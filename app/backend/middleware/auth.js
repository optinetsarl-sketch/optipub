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

// Essai gratuit : nombre de publications réussies autorisées (photo ou vidéo)
const TRIAL_PUBLICATIONS = () => Math.max(1, Number(process.env.TRIAL_PUBLICATIONS) || 3);

// État d'accès d'un compte (le propriétaire OPTINET n'est jamais limité)
async function accessStatus(user) {
  if (await isOwner(user)) return { active: true, plan: 'owner', endsAt: null };
  const now = Date.now();
  const plan = user.plan || 'unlimited';
  if (plan === 'blocked') return { active: false, plan, endsAt: null };
  if (plan === 'trial') {
    const Post = require('../models/Post');
    const limit = TRIAL_PUBLICATIONS();
    const used = await Post.countDocuments({ userId: user._id, status: { $in: ['published', 'partial'] } });
    return { active: used < limit, plan, endsAt: null, used, limit, remaining: Math.max(0, limit - used), accountsLimit: TRIAL_ACCOUNTS() };
  }
  if (plan === 'active') {
    const end = user.subscriptionEndsAt ? new Date(user.subscriptionEndsAt) : null;
    return { active: !end || now < end.getTime(), plan, endsAt: end };
  }
  return { active: true, plan: 'unlimited', endsAt: null };
}

// Essai gratuit : nombre maximum de comptes sociaux connectés
const TRIAL_ACCOUNTS = () => Math.max(1, Number(process.env.TRIAL_ACCOUNTS) || 2);

// Peut-on connecter (ou reconnecter) ce réseau ? Pendant l'essai : 2 comptes au maximum.
async function canAddAccount(user, platform) {
  const st = await accessStatus(user);
  if (st.plan !== 'trial') return { ok: true };
  const SocialAccount = require('../models/SocialAccount');
  const already = await SocialAccount.findOne({ userId: user._id, platform, status: 'connected' });
  if (already) return { ok: true }; // reconnexion d'un compte déjà compté
  const limit = TRIAL_ACCOUNTS();
  const n = await SocialAccount.countDocuments({ userId: user._id, status: 'connected' });
  if (n < limit) return { ok: true };
  return { ok: false, limit, message: `Pendant l'essai gratuit, vous pouvez connecter ${limit} comptes au maximum. Abonnez-vous pour en connecter davantage.` };
}

// Bloque publier / connecter / envoyer des médias quand l'essai ou l'abonnement est terminé
const requireActive = async (req, res, next) => {
  const st = await accessStatus(req.user);
  if (st.active) return next();
  res.status(402).json({
    success: false, accessExpired: true, plan: st.plan,
    message: st.plan === 'blocked'
      ? 'Votre compte est suspendu. Contactez OPTINET : +228 90 74 84 65.'
      : `Vous avez utilisé vos ${st.limit || 3} publications gratuites. Abonnez-vous pour continuer à publier.`,
  });
};

const adminOnly = (req, res, next) => {
  if (req.user && req.user.role === 'admin') return next();
  res.status(403).json({ success: false, message: 'Accès réservé aux administrateurs' });
};

module.exports = { protect, adminOnly, ownerOnly, isOwner, accessStatus, requireActive, canAddAccount, TRIAL_PUBLICATIONS, TRIAL_ACCOUNTS };
