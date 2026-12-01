import { supabase } from './supabase.js';

const $ = (id) => document.getElementById(id);

// Laisse vide : l'adresse de index.html est déduite de celle de cette page.
// Si besoin, mets l'adresse complète, par exemple :
// 'https://ton-compte.github.io/ton-depot/index.html'
const SITE_URL = '';

let lastData = null;
let guestState = null;
let invitations = [];
let invitationsSaved = true;
let busy = false;

// ---------- Utilitaires ----------

function showMessage(id, message, type = '') {
  const element = $(id);
  element.textContent = message;
  element.className = 'admin-message ' + type;
}

function siteBase() {
  return SITE_URL || new URL('index.html', window.location.href).href;
}

function personalLink(code) {
  return `${siteBase()}#${code}`;
}

function guestLink(code) {
  return `${siteBase()}#i=${code}`;
}

// Neutralise les cellules qui seraient interprétées comme une formule Excel.
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function downloadCSV(filename, rows) {
  const content = '\uFEFF' + rows
    .map((row) => row.map(csvCell).join(';'))
    .join('\r\n');

  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = filename;
  link.click();

  URL.revokeObjectURL(url);
}

function addCell(row, value) {
  const cell = document.createElement('td');
  cell.textContent = value ?? '—';
  row.appendChild(cell);
  return cell;
}

function emptyRow(table, columns, text) {
  const row = document.createElement('tr');
  const cell = document.createElement('td');
  cell.colSpan = columns;
  cell.textContent = text;
  row.appendChild(cell);
  table.appendChild(row);
}

function formatDate(iso) {
  return iso ? new Date(iso).toLocaleString('fr-FR') : '—';
}

async function copyText(text, button, defaultLabel) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copié ✓';
  } catch (_) {
    button.textContent = 'Copie impossible';
  }
  setTimeout(() => { button.textContent = defaultLabel; }, 1800);
}

const CATEGORY_LABELS = { membre: 'Membre', postulant: 'Postulant' };

const STATUS_LABELS = {
  active: 'Active',
  used: 'Utilisée',
  disabled: 'Désactivée'
};

const REASON_LABELS = {
  invalid_code: 'Code invalide',
  code_disabled: 'Code désactivé',
  draw_closed: 'Tirage fermé',
  no_color_available: 'Plus de place disponible',
  participant_not_found: 'Personne introuvable',
  code_already_used: 'Code déjà utilisé',
  guest_invalid_access: "Code d'accès invités invalide",
  guest_closed: 'Tirage invités fermé',
  guest_no_color: 'Tirage invités complet',
  guest_is_participant: 'Invité déjà dans la liste des participants'
};

const label = (map, key) => map[key] || key || '—';

// ---------- Appels au serveur ----------

async function callAdmin(name, body = {}) {
  const { data, error } = await supabase.functions.invoke(name, { body });

  if (!error) return { ok: true, status: 200, data };

  let message = '';
  try {
    const payload = await error.context.json();
    message = payload?.error || payload?.message || '';
  } catch (_) { /* pas de détail disponible */ }

  return {
    ok: false,
    status: error.context?.status ?? 0,
    message: message || error.message
  };
}

// ---------- Écrans ----------

function displayLogin() {
  $('login-section').hidden = false;
  $('dashboard-section').hidden = true;
}

function displayDashboard() {
  $('login-section').hidden = true;
  $('dashboard-section').hidden = false;
}

function resetState() {
  lastData = null;
  guestState = null;
  invitations = [];
  invitationsSaved = true;
  $('invitations-section').hidden = true;
  $('invitations-table').replaceChildren();
  $('access-code-box').hidden = true;
  $('access-code-value').textContent = '';
  $('guest-link').textContent = '';
}

// ---------- Affichage : participants ----------

function renderDrawState(open) {
  const pill = $('draw-status');
  pill.textContent = open ? 'Tirage ouvert' : 'Tirage fermé';
  pill.className = 'status-pill ' + (open ? 'open' : 'closed');
  $('toggle-draw-button').textContent =
    open ? 'Fermer le tirage' : 'Ouvrir le tirage';
}

function renderQuotas(quotas) {
  const container = $('quota-container');
  container.replaceChildren();

  for (const quota of quotas) {
    const box = document.createElement('div');
    box.className = 'quota-box';

    const title = document.createElement('strong');
    title.textContent = quota.color;

    const count = document.createElement('p');
    count.textContent = `${quota.assigned} / ${quota.quota} attribuées`;

    const remaining = document.createElement('small');
    remaining.textContent = `${quota.remaining} place(s) restante(s)`;

    box.append(title, count, remaining);
    container.appendChild(box);
  }
}

function renderAuthorized(people) {
  const table = $('authorized-participants-table');
  table.replaceChildren();

  $('authorized-total').textContent = people.length;
  $('authorized-members-count').textContent =
    people.filter((p) => p.category === 'membre').length;
  $('authorized-applicants-count').textContent =
    people.filter((p) => p.category === 'postulant').length;

  if (!people.length) {
    emptyRow(table, 6, 'Aucune personne autorisée trouvée.');
    return;
  }

  for (const person of people) {
    const row = document.createElement('tr');

    addCell(row, person.full_name);
    addCell(row, label(CATEGORY_LABELS, person.category));
    addCell(row, label(STATUS_LABELS, person.authorization_status));
    addCell(row, person.assigned_color || '—');
    addCell(row, person.drawn_at ? formatDate(person.drawn_at) : 'Non effectué');

    const codeCell = addCell(row, '');

    if (person.drawn_at) {
      codeCell.textContent = 'Utilisé';
    } else if (person.authorization_status === 'disabled') {
      codeCell.textContent = 'Désactivé';
    } else if (!person.has_invitation) {
      codeCell.textContent = 'Non généré';
    } else {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary-button';
      button.textContent = 'Régénérer';
      button.addEventListener('click', () => regenerate(person, button));
      codeCell.appendChild(button);
    }

    table.appendChild(row);
  }
}

function renderAttempts(attempts) {
  const table = $('attempts-table');
  table.replaceChildren();

  if (!attempts.length) {
    emptyRow(table, 3, 'Aucune tentative refusée.');
    return;
  }

  for (const attempt of attempts) {
    const row = document.createElement('tr');

    addCell(row, attempt.full_name || attempt.email || 'Code inconnu');
    addCell(row, label(REASON_LABELS, attempt.reason));
    addCell(row, formatDate(attempt.attempted_at));

    table.appendChild(row);
  }
}

function renderInvitations() {
  const table = $('invitations-table');
  table.replaceChildren();

  $('invitations-section').hidden = invitations.length === 0;

  for (const item of invitations) {
    const row = document.createElement('tr');

    addCell(row, item.full_name);
    addCell(row, label(CATEGORY_LABELS, item.category));

    const linkCell = addCell(row, '');
    linkCell.style.overflowWrap = 'anywhere';

    const link = personalLink(item.code);
    const text = document.createElement('div');
    text.textContent = link;

    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'secondary-button';
    copy.textContent = 'Copier le lien';
    copy.style.marginTop = '8px';
    copy.addEventListener('click', () =>
      copyText(link, copy, 'Copier le lien')
    );

    linkCell.append(text, copy);
    table.appendChild(row);
  }
}

function addInvitation(item) {
  const index = invitations.findIndex((i) => i.full_name === item.full_name);
  if (index >= 0) invitations[index] = item;
  else invitations.push(item);

  invitationsSaved = false;
  renderInvitations();
}

// ---------- Affichage : invités ----------

function renderGuestState(open, hasCode) {
  const pill = $('guest-status');

  if (!hasCode) {
    pill.textContent = "Pas de code d'accès";
    pill.className = 'status-pill';
  } else {
    pill.textContent = open ? 'Tirage invités ouvert' : 'Tirage invités fermé';
    pill.className = 'status-pill ' + (open ? 'open' : 'closed');
  }

  $('toggle-guest-button').textContent =
    open ? 'Fermer le tirage invités' : 'Ouvrir le tirage invités';

  $('generate-access-button').textContent =
    hasCode ? "Remplacer le code d'accès" : "Créer le code d'accès";
}

function renderGuestQuotas(quotas) {
  const container = $('guest-quota-container');
  container.replaceChildren();

  for (const quota of quotas) {
    const box = document.createElement('div');
    box.className = 'quota-box';

    const title = document.createElement('strong');
    title.textContent = quota.color;

    const count = document.createElement('p');
    count.textContent = `${quota.assigned} invité(s)`;

    box.append(title, count);
    container.appendChild(box);
  }
}

function renderGuests(guests) {
  const table = $('guests-table');
  table.replaceChildren();

  $('guest-count').textContent = guests.length;

  if (!guests.length) {
    emptyRow(table, 4, "Aucun invité n'a encore tiré sa couleur.");
    return;
  }

  for (const guest of guests) {
    const row = document.createElement('tr');

    addCell(row, guest.full_name);
    addCell(row, guest.assigned_color);
    addCell(row, formatDate(guest.drawn_at));

    const actionCell = addCell(row, '');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary-button';
    button.textContent = 'Annuler';
    button.addEventListener('click', () => cancelGuest(guest, button));
    actionCell.appendChild(button);

    table.appendChild(row);
  }
}

function showAccessCode(code) {
  const raw = code.replace(/[\s-]+/g, '');

  $('access-code-value').textContent = code;
  $('guest-link').textContent = guestLink(raw);
  $('access-code-box').hidden = false;

  $('copy-access-button').onclick = () =>
    copyText(code, $('copy-access-button'), 'Copier le code');
  $('copy-link-button').onclick = () =>
    copyText(guestLink(raw), $('copy-link-button'), 'Copier le lien invités');
}

// ---------- Chargement ----------

async function loadGuests() {
  const res = await callAdmin('manage-guests', { action: 'status' });

  if (!res.ok || !res.data?.success) {
    console.error('Guests error:', res);
    showMessage(
      'guest-message',
      'Impossible de charger les invités. Réessaie dans un instant.',
      'error'
    );
    return false;
  }

  guestState = res.data;

  renderGuestState(res.data.guest_open === true, res.data.has_access_code === true);
  renderGuestQuotas(res.data.quotas || []);
  renderGuests(res.data.guests || []);
  return true;
}

async function loadDashboard() {
  showMessage('dashboard-message', 'Actualisation des données...');

  const res = await callAdmin('admin-dashboard');

  if (res.status === 401 || res.status === 403) {
    await supabase.auth.signOut();
    resetState();
    displayLogin();
    showMessage(
      'login-message',
      res.status === 403
        ? "Ce compte n'a pas accès à l'administration."
        : 'Session expirée. Reconnecte-toi.',
      'error'
    );
    return false;
  }

  if (!res.ok || !res.data?.success) {
    console.error('Dashboard error:', res);
    showMessage(
      'dashboard-message',
      'Impossible de charger le tableau de bord. Réessaie dans un instant.',
      'error'
    );
    return false;
  }

  const data = res.data;
  lastData = data;

  $('event-name').textContent = data.event?.event_name || 'Brunch Rotaract';
  renderDrawState(data.event?.draw_open === true);

  $('invited-count').textContent =
    `${data.summary.invited} / ${data.summary.total}`;
  $('drawn-count').textContent = data.summary.drawn;
  $('pending-count').textContent = data.summary.remaining;

  renderQuotas(data.quotas || []);
  renderAuthorized(data.authorized_participants || []);
  renderAttempts(data.refused_attempts || []);

  await loadGuests();

  showMessage('dashboard-message', 'Données actualisées.', 'success');
  return true;
}

// ---------- Connexion ----------

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();

  const email = $('admin-email').value.trim();
  const password = $('admin-password').value;

  const button = $('login-button');
  button.disabled = true;
  button.textContent = 'Connexion...';
  showMessage('login-message', '');

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password
    });

    if (error) throw error;
    if (!data.user) throw new Error('Utilisateur introuvable.');

    displayDashboard();
    await loadDashboard();

  } catch (error) {
    console.error(error);
    showMessage('login-message', error.message || 'Connexion impossible.', 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'Se connecter';
  }
});

$('logout-button').addEventListener('click', async () => {
  if (!invitationsSaved && invitations.length) {
    const leave = window.confirm(
      "Des codes générés n'ont pas été téléchargés et seront perdus.\n\n" +
      'Te déconnecter quand même ?'
    );
    if (!leave) return;
  }

  const { error } = await supabase.auth.signOut();

  if (error) {
    showMessage('dashboard-message', error.message, 'error');
    return;
  }

  resetState();
  displayLogin();
});

$('refresh-button').addEventListener('click', loadDashboard);

// ---------- Tirage des participants : ouverture et fermeture ----------

$('toggle-draw-button').addEventListener('click', async () => {
  if (busy) return;

  const wantOpen = !(lastData?.event?.draw_open === true);

  if (wantOpen) {
    const confirmed = window.confirm(
      'Ouvrir le tirage ?\n\n' +
      'Toute personne qui possède un code valide pourra tirer sa couleur.'
    );
    if (!confirmed) return;
  }

  busy = true;
  const button = $('toggle-draw-button');
  button.disabled = true;
  showMessage('draw-message', '');

  try {
    const res = await callAdmin('set-draw-state', { open: wantOpen });

    if (!res.ok || !res.data?.success) {
      throw new Error(res.message || res.data?.error || 'Action refusée.');
    }

    const open = res.data.draw_open === true;
    if (lastData?.event) lastData.event.draw_open = open;
    renderDrawState(open);

    showMessage(
      'draw-message',
      open ? 'Le tirage est ouvert.' : 'Le tirage est fermé.',
      'success'
    );

  } catch (error) {
    console.error(error);
    showMessage('draw-message', error.message || 'Action impossible.', 'error');
  } finally {
    busy = false;
    button.disabled = false;
  }
});

// ---------- Codes d'invitation des participants ----------

$('generate-invitations-button').addEventListener('click', async () => {
  if (busy) return;
  busy = true;

  const button = $('generate-invitations-button');
  button.disabled = true;
  button.textContent = 'Génération...';
  showMessage('invitation-message', '');

  try {
    const res = await callAdmin('generate-invitations');

    if (!res.ok || !res.data?.success) {
      throw new Error(res.message || res.data?.error || 'Génération refusée.');
    }

    const created = res.data.invitations || [];

    if (!created.length) {
      showMessage(
        'invitation-message',
        res.data.message || 'Aucune nouvelle invitation à générer.',
        'success'
      );
      return;
    }

    for (const item of created) {
      addInvitation({
        full_name: item.full_name,
        category: item.category,
        code: item.invitation_code
      });
    }

    showMessage(
      'invitation-message',
      `${created.length} code(s) généré(s). Télécharge le fichier CSV ` +
      'maintenant : les codes ne seront plus récupérables ensuite.',
      'success'
    );

    await loadDashboard();

  } catch (error) {
    console.error(error);
    showMessage(
      'invitation-message',
      error.message || 'Génération impossible.',
      'error'
    );
  } finally {
    busy = false;
    button.disabled = false;
    button.textContent = 'Générer les codes manquants';
  }
});

async function regenerate(person, button) {
  if (busy) return;

  const confirmed = window.confirm(
    `Régénérer le code de ${person.full_name} ?\n\n` +
    'Son ancien code cessera de fonctionner.'
  );
  if (!confirmed) return;

  busy = true;
  button.disabled = true;
  showMessage('authorized-message', '');

  try {
    const res = await callAdmin('regenerate-invitation', { id: person.id });

    if (!res.ok || !res.data?.success) {
      throw new Error(res.message || res.data?.error || 'Régénération refusée.');
    }

    addInvitation({
      full_name: person.full_name,
      category: person.category,
      code: res.data.invitation_code
    });

    showMessage(
      'authorized-message',
      `Nouveau code créé pour ${person.full_name}. ` +
      "Il apparaît dans la section « Codes d'invitation » : télécharge-le.",
      'success'
    );

    await loadDashboard();

  } catch (error) {
    console.error(error);
    showMessage(
      'authorized-message',
      error.message || 'Régénération impossible.',
      'error'
    );
  } finally {
    busy = false;
    button.disabled = false;
  }
}

// ---------- Tirage des invités ----------

$('generate-access-button').addEventListener('click', async () => {
  if (busy) return;

  if (guestState?.has_access_code) {
    const confirmed = window.confirm(
      "Remplacer le code d'accès ?\n\n" +
      "L'ancien code cessera de fonctionner tout de suite. " +
      'Les invités qui ont déjà tiré gardent leur couleur.'
    );
    if (!confirmed) return;
  }

  busy = true;
  const button = $('generate-access-button');
  button.disabled = true;
  showMessage('guest-message', '');

  try {
    const res = await callAdmin('manage-guests', { action: 'generate_code' });

    if (!res.ok || !res.data?.success) {
      throw new Error(res.message || res.data?.error || 'Création refusée.');
    }

    showAccessCode(res.data.access_code);

    showMessage(
      'guest-message',
      "Code d'accès créé. Note-le maintenant : il ne sera plus affiché.",
      'success'
    );

    await loadGuests();

  } catch (error) {
    console.error(error);
    showMessage('guest-message', error.message || 'Création impossible.', 'error');
  } finally {
    busy = false;
    button.disabled = false;
  }
});

$('toggle-guest-button').addEventListener('click', async () => {
  if (busy) return;

  const wantOpen = !(guestState?.guest_open === true);

  if (wantOpen) {
    const confirmed = window.confirm(
      'Ouvrir le tirage des invités ?\n\n' +
      "Toute personne qui connaît le code d'accès pourra tirer sa couleur."
    );
    if (!confirmed) return;
  }

  busy = true;
  const button = $('toggle-guest-button');
  button.disabled = true;
  showMessage('guest-message', '');

  try {
    const res = await callAdmin('manage-guests', {
      action: 'set_open',
      open: wantOpen
    });

    if (!res.ok || !res.data?.success) {
      throw new Error(res.message || res.data?.error || 'Action refusée.');
    }

    showMessage(
      'guest-message',
      res.data.guest_open
        ? 'Le tirage des invités est ouvert.'
        : 'Le tirage des invités est fermé.',
      'success'
    );

    await loadGuests();

  } catch (error) {
    console.error(error);
    showMessage('guest-message', error.message || 'Action impossible.', 'error');
  } finally {
    busy = false;
    button.disabled = false;
  }
});

async function cancelGuest(guest, button) {
  if (busy) return;

  const confirmed = window.confirm(
    `Annuler le tirage de ${guest.full_name} (${guest.assigned_color}) ?\n\n` +
    'Sa couleur sera libérée et il pourra tirer à nouveau.'
  );
  if (!confirmed) return;

  busy = true;
  button.disabled = true;
  showMessage('guest-message', '');

  try {
    const res = await callAdmin('manage-guests', {
      action: 'cancel',
      id: guest.id
    });

    if (!res.ok || !res.data?.success) {
      throw new Error(res.message || res.data?.error || 'Annulation refusée.');
    }

    showMessage(
      'guest-message',
      `Le tirage de ${res.data.full_name} a été annulé.`,
      'success'
    );

    await loadGuests();

  } catch (error) {
    console.error(error);
    showMessage('guest-message', error.message || 'Annulation impossible.', 'error');
  } finally {
    busy = false;
    button.disabled = false;
  }
}

// ---------- Exports CSV ----------

$('download-invitations-button').addEventListener('click', () => {
  if (!invitations.length) return;

  const rows = [
    ['Nom et prénoms', 'Catégorie', 'Lien personnel'],
    ...invitations.map((i) => [
      i.full_name,
      label(CATEGORY_LABELS, i.category),
      personalLink(i.code)
    ])
  ];

  downloadCSV('invitations-rotaract.csv', rows);
  invitationsSaved = true;
});

$('export-results-button').addEventListener('click', () => {
  const people = lastData?.authorized_participants;

  if (!people?.length) {
    showMessage('authorized-message', 'Aucune donnée à exporter.', 'error');
    return;
  }

  const rows = [
    ['Nom et prénoms', 'Catégorie', 'Couleur', 'Date du tirage'],
    ...people.map((p) => [
      p.full_name,
      label(CATEGORY_LABELS, p.category),
      p.assigned_color || 'En attente',
      p.drawn_at ? formatDate(p.drawn_at) : 'Non effectué'
    ])
  ];

  downloadCSV('resultats-rotaract.csv', rows);
});

$('export-guests-button').addEventListener('click', () => {
  const guests = guestState?.guests;

  if (!guests?.length) {
    showMessage('guest-message', 'Aucun invité à exporter.', 'error');
    return;
  }

  const rows = [
    ['Nom et prénoms', 'Couleur', 'Date du tirage'],
    ...guests.map((g) => [
      g.full_name,
      g.assigned_color,
      formatDate(g.drawn_at)
    ])
  ];

  downloadCSV('invites-rotaract.csv', rows);
});

// Avertir avant de fermer la page si des codes n'ont pas été téléchargés.
window.addEventListener('beforeunload', (event) => {
  if (!invitationsSaved && invitations.length) {
    event.preventDefault();
    event.returnValue = '';
  }
});

// ---------- Démarrage : restaurer la session ----------

try {
  const { data } = await supabase.auth.getSession();

  if (data.session) {
    displayDashboard();
    await loadDashboard();
  } else {
    displayLogin();
  }
} catch (error) {
  console.error(error);
  displayLogin();
}