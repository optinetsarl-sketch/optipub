const { google } = require('googleapis');
const fs = require('fs');

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || process.env.YOUTUBE_REDIRECT_URI;

function isConfigured() {
  return Boolean(CLIENT_ID && CLIENT_SECRET && REDIRECT_URI);
}

function authUrl(state) {
  if (!isConfigured()) {
    throw new Error('Google OAuth non configuré (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REDIRECT_URI)');
  }

  const oauth = new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);
  return oauth.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: [
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/userinfo.email',
    ],
    state,
  });
}

async function exchangeCode(code) {
  if (!isConfigured()) {
    throw new Error('Google OAuth non configuré (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REDIRECT_URI)');
  }

  const oauth = new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);
  const { tokens } = await oauth.getToken(code);
  return tokens;
}

async function getUserInfo(accessToken) {
  const oauth = new google.auth.OAuth2();
  oauth.setCredentials({ access_token: accessToken });
  const people = google.oauth2({ version: 'v2', auth: oauth });
  const { data } = await people.userinfo.get();
  return data;
}

async function getChannelInfo(accessToken) {
  const oauth = new google.auth.OAuth2();
  oauth.setCredentials({ access_token: accessToken });
  const youtube = google.youtube({ version: 'v3', auth: oauth });
  const { data } = await youtube.channels.list({ part: ['id', 'snippet'], mine: true });
  const channel = data.items && data.items[0];
  if (!channel) throw new Error('Aucune chaîne YouTube accessible pour ce compte Google');
  return { id: channel.id, title: channel.snippet && channel.snippet.title };
}

// Ajoute une vidéo à la playlist portant ce titre (créée si elle n'existe pas).
// N'échoue jamais la publication : renvoie un avertissement en cas de souci.
async function addToPlaylist(youtube, videoId, playlistTitle) {
  try {
    let playlistId = null, pageToken;
    do {
      const r = await youtube.playlists.list({ part: ['snippet'], mine: true, maxResults: 50, pageToken });
      const found = (r.data.items || []).find(p => (p.snippet.title || '').trim().toLowerCase() === playlistTitle.toLowerCase());
      if (found) playlistId = found.id;
      pageToken = r.data.nextPageToken;
    } while (!playlistId && pageToken);
    if (!playlistId) {
      const created = await youtube.playlists.insert({
        part: ['snippet', 'status'],
        requestBody: { snippet: { title: playlistTitle, description: 'OPTINET SARLU — ' + playlistTitle }, status: { privacyStatus: 'public' } },
      });
      playlistId = created.data.id;
    }
    await youtube.playlistItems.insert({
      part: ['snippet'],
      requestBody: { snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } },
    });
    return { playlistId };
  } catch (err) {
    return { playlistWarning: 'Vidéo envoyée, mais ajout à la playlist impossible : ' + (err.message || err) };
  }
}

async function publish({ token, refreshToken, title, description, filePath, tags = [], privacy = 'private', playlistTitle = null }) {
  if (!isConfigured()) {
    throw new Error('Google YouTube OAuth non configuré (.env)');
  }
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error('Fichier vidéo YouTube introuvable');
  }

  const oauth = new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);
  oauth.setCredentials({
    access_token: token,
    refresh_token: refreshToken || undefined,
  });

  // Le jeton d'accès Google expire après 1 h. L'envoi d'une vidéo se fait en flux :
  // la bibliothèque ne peut pas le renvoyer après un refus 401. On renouvelle donc
  // le jeton AVANT l'envoi, grâce au jeton de rafraîchissement.
  if (refreshToken) {
    try {
      const { credentials } = await oauth.refreshAccessToken();
      oauth.setCredentials({ ...credentials, refresh_token: credentials.refresh_token || refreshToken });
    } catch (err) {
      const reason = (err && err.response && err.response.data && err.response.data.error) || err.message;
      throw new Error(`Connexion YouTube expirée (${reason}). Ouvrez Réseaux → YouTube → Renouveler, puis réessayez.`);
    }
  }

  const youtube = google.youtube({ version: 'v3', auth: oauth });
  const response = await youtube.videos.insert({
    part: ['snippet', 'status'],
    notifySubscribers: false,
    requestBody: {
      snippet: {
        title: title || 'OPTINET video',
        description: description || '',
        tags: Array.isArray(tags) ? tags.slice(0, 50).map(t => String(t).replace(/^#/, '')) : [],
      },
      status: {
        privacyStatus: privacy,
      },
    },
    media: {
      mimeType: 'video/*',
      body: fs.createReadStream(filePath),
    },
  });

  const videoId = response.data.id;
  const extra = (videoId && playlistTitle) ? await addToPlaylist(youtube, videoId, playlistTitle) : {};
  return {
    id: videoId,
    permalink: videoId ? `https://www.youtube.com/watch?v=${videoId}` : null,
    ...extra,
  };
}

module.exports = { isConfigured, authUrl, exchangeCode, getUserInfo, getChannelInfo, publish };
