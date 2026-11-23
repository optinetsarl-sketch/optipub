const express = require('express');
const jwt = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const User = require('../models/User');
const { protect, ownerOnly, isOwner } = require('../middleware/auth');

// Inscriptions publiques fermées par défaut (REGISTRATION_OPEN=true pour les rouvrir).
const registrationOpen = () => String(process.env.REGISTRATION_OPEN || '').toLowerCase() === 'true';

// Limite simple des tentatives de connexion : 10 essais / 15 min par IP + email.
const attempts = new Map();
function tooManyAttempts(key) {
  const now = Date.now(), win = 15 * 60 * 1000;
  const list = (attempts.get(key) || []).filter(t => now - t < win);
  attempts.set(key, list);
  return list.length >= 10;
}
function recordFailure(key) { const l = attempts.get(key) || []; l.push(Date.now()); attempts.set(key, l); }

const router = express.Router();

const generateToken = (id) =>
  jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });

// POST /api/auth/register
router.post('/register', [
  body('name').notEmpty().withMessage('Le nom est requis'),
  body('email').isEmail().withMessage('Email invalide'),
  body('password').isLength({ min: 6 }).withMessage('Mot de passe : 6 caractères minimum'),
], async (req, res) => {
  if (!registrationOpen()) {
    return res.status(403).json({ success: false, message: 'Les inscriptions sont fermées pour le moment. Contactez OPTINET : +228 90 74 84 65.' });
  }
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, errors: errors.array() });

  try {
    const { name, email, password, company, phone } = req.body;
    const exists = await User.findOne({ email });
    if (exists) return res.status(400).json({ success: false, message: 'Email déjà utilisé' });

    const user = await User.create({ name, email, password, company, phone });
    res.status(201).json({
      success: true,
      message: 'Compte créé avec succès',
      token: generateToken(user._id),
      user: { id: user._id, name: user.name, email: user.email, role: user.role, company: user.company }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/auth/login
router.post('/login', [
  body('email').isEmail().withMessage('Email invalide'),
  body('password').notEmpty().withMessage('Mot de passe requis'),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, errors: errors.array() });

  try {
    const { email, password } = req.body;
    const key = (req.ip || '') + '|' + String(email).toLowerCase();
    if (tooManyAttempts(key)) {
      return res.status(429).json({ success: false, message: 'Trop de tentatives. Réessayez dans 15 minutes.' });
    }
    const user = await User.findOne({ email }).select('+password');
    if (!user || !(await user.matchPassword(password))) {
      recordFailure(key);
      return res.status(401).json({ success: false, message: 'Email ou mot de passe incorrect' });
    }
    attempts.delete(key);
    user.lastLogin = new Date();
    await user.save({ validateBeforeSave: false });

    res.json({
      success: true,
      token: generateToken(user._id),
      user: { id: user._id, name: user.name, email: user.email, role: user.role, company: user.company, isOwner: await isOwner(user) }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/auth/config — l'interface sait si l'inscription est ouverte
router.get('/config', (req, res) => {
  res.json({ success: true, registrationOpen: registrationOpen() });
});

// GET /api/auth/me
router.get('/me', protect, async (req, res) => {
  res.json({ success: true, user: { ...req.user.toObject(), isOwner: await isOwner(req.user) } });
});

// POST /api/auth/users — l'équipe OPTINET crée un compte pour une personne de confiance
router.post('/users', protect, ownerOnly, [
  body('name').notEmpty().withMessage('Le nom est requis'),
  body('email').isEmail().withMessage('Email invalide'),
  body('password').isLength({ min: 10 }).withMessage('Mot de passe : 10 caractères minimum'),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, message: errors.array()[0].msg });
  try {
    const { name, email, password, company, phone } = req.body;
    if (await User.findOne({ email: String(email).toLowerCase() })) {
      return res.status(400).json({ success: false, message: 'Email déjà utilisé' });
    }
    const user = await User.create({ name, email, password, company, phone, role: 'user' });
    res.status(201).json({ success: true, message: 'Compte créé', user: { id: user._id, name: user.name, email: user.email } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/auth/profile
router.put('/profile', protect, async (req, res) => {
  try {
    const { name, company, phone } = req.body;
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { name, company, phone },
      { new: true, runValidators: true }
    );
    res.json({ success: true, user });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/auth/password
router.put('/password', protect, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Mot de passe actuel et nouveau mot de passe requis' });
    }
    const user = await User.findById(req.user._id).select('+password');
    if (!(await user.matchPassword(currentPassword))) {
      return res.status(400).json({ success: false, message: 'Mot de passe actuel incorrect' });
    }
    if (newPassword.length < 10) {
      return res.status(400).json({ success: false, message: 'Nouveau mot de passe : 10 caractères minimum' });
    }
    const local = (user.email || '').split('@')[0].toLowerCase();
    const np = newPassword.toLowerCase();
    const npCore = np.replace(/[^a-z0-9]/g, '');
    if (local.length >= 4 && (np.includes(local) || (npCore.length >= 4 && local.includes(npCore)))) {
      return res.status(400).json({ success: false, message: 'Le mot de passe ne doit pas ressembler à votre email' });
    }
    if (await user.matchPassword(newPassword)) {
      return res.status(400).json({ success: false, message: 'Le nouveau mot de passe doit être différent de l\'actuel' });
    }
    user.password = newPassword;
    await user.save();
    res.json({ success: true, message: 'Mot de passe mis à jour' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
