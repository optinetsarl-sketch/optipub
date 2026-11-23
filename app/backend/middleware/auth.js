const jwt = require('jsonwebtoken');
const User = require('../models/User');

const protect = async (req, res, next) => {
  let token;

  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    return res.status(401).json({ success: false, message: 'Non autorisé — token manquant' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = await User.findById(decoded.id);
    if (!req.user) return res.status(401).json({ success: false, message: 'Utilisateur introuvable' });
    next();
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Token invalide ou expiré' });
  }
};

// Propriétaire de la plateforme (équipe OPTINET) :
//  - rôle admin, OU
//  - email listé dans ADMIN_EMAILS (séparés par des virgules), OU
//  - si ADMIN_EMAILS est vide : le tout premier compte créé.
// Seul le propriétaire peut publier sur le Site / le Journal OPTINET et créer des comptes.
let firstUserId = null;
async function isOwner(user) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const list = (process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (list.length) return list.includes(String(user.email || '').toLowerCase());
  if (!firstUserId) {
    const first = await User.findOne({}).sort({ _id: 1 }).select('_id');
    firstUserId = first ? String(first._id) : null;
  }
  return String(user._id) === firstUserId;
}

const ownerOnly = async (req, res, next) => {
  if (await isOwner(req.user)) return next();
  res.status(403).json({ success: false, message: 'Action réservée à l\'équipe OPTINET' });
};

const adminOnly = (req, res, next) => {
  if (req.user && req.user.role === 'admin') return next();
  res.status(403).json({ success: false, message: 'Accès réservé aux administrateurs' });
};

module.exports = { protect, adminOnly, ownerOnly, isOwner };
