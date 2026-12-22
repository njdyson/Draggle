// Receives Draggle's encrypted nightly backups from the VPS, stores them in
// Google Drive, and emails the owner when a backup fails or does not arrive.
// Its Drive permission (drive.file) covers only files this script creates.
// See "Backups" in DEPLOY.md.

const FOLDER_NAME = 'Draggle backups';
const KEEP_DAYS = 30;
const KEEP_AT_LEAST = 7;
const MAX_AGE_HOURS = 26;
const NAME_PATTERN = /^draggle-\d{8}-\d{6}\.tar\.gz\.enc$/;

// Run once from the editor, before deploying.
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('FOLDER_ID')) {
    const folder = Drive.Files.create({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' });
    props.setProperty('FOLDER_ID', folder.id);
  }
  props.setProperty('OWNER_EMAIL', Session.getEffectiveUser().getEmail());
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('checkBackups').timeBased().everyDays(1).atHour(8).create();
  console.log('Setup finished. Now deploy as a web app.');
}

// Run from the editor to let a different server (or a new token) pair.
function resetPairing() {
  PropertiesService.getScriptProperties().deleteProperty('TOKEN');
}

function doPost(e) {
  let result;
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    result = handle(JSON.parse(e.postData.contents));
  } catch (err) {
    console.error(err);
    result = { ok: false, error: 'Request failed' };
  } finally {
    lock.releaseLock();
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function handle(body) {
  const props = PropertiesService.getScriptProperties();
  const token = typeof body.token === 'string' ? body.token : '';
  const expected = props.getProperty('TOKEN');

  // The first sender pairs; after that only the same token is accepted.
  if (body.action === 'pair' && !expected && token.length >= 40) {
    props.setProperty('TOKEN', token);
    return { ok: true };
  }
  if (!expected || token !== expected) return { ok: false, error: 'Not authorised' };

  if (body.action === 'pair') return { ok: true };
  if (body.action === 'failed') {
    notify('Draggle backup failed', 'The nightly backup on the VPS failed:\n\n' + String(body.error).slice(0, 1000));
    return { ok: true };
  }
  if (body.action === 'store') return store(body, props.getProperty('FOLDER_ID'));
  return { ok: false, error: 'Unknown action' };
}

function store(body, folderId) {
  if (!NAME_PATTERN.test(body.name)) return { ok: false, error: 'Bad file name' };
  const blob = Utilities.newBlob(Utilities.base64Decode(body.data), 'application/octet-stream', body.name);
  const file = Drive.Files.create({ name: body.name, parents: [folderId] }, blob, { fields: 'id,md5Checksum' });
  // The VPS compares the checksum, so a damaged copy counts as a failure.
  if (file.md5Checksum === body.md5) prune(folderId);
  return { ok: true, md5: file.md5Checksum };
}

function listBackups(folderId) {
  const files = [];
  let pageToken;
  do {
    const page = Drive.Files.list({
      q: "'" + folderId + "' in parents and trashed = false",
      orderBy: 'createdTime desc',
      pageSize: 100,
      pageToken: pageToken,
      fields: 'nextPageToken,files(id,name,createdTime)',
    });
    files.push(...(page.files || []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return files.filter((f) => NAME_PATTERN.test(f.name));
}

function prune(folderId) {
  const cutoff = Date.now() - KEEP_DAYS * 86400000;
  listBackups(folderId).slice(KEEP_AT_LEAST)
    .filter((f) => new Date(f.createdTime).getTime() < cutoff)
    .forEach((f) => Drive.Files.update({ trashed: true }, f.id));
}

// Runs every morning, so it also catches a VPS that is down or silent.
function checkBackups() {
  let problem = '';
  try {
    const newest = listBackups(PropertiesService.getScriptProperties().getProperty('FOLDER_ID'))[0];
    if (!newest) {
      problem = 'There are no backups in the Drive folder "' + FOLDER_NAME + '".';
    } else if (Date.now() - new Date(newest.createdTime).getTime() > MAX_AGE_HOURS * 3600000) {
      problem = 'No new backup arrived last night. The newest is ' + newest.name + '.';
    }
  } catch (err) {
    problem = 'The backup folder could not be checked: ' + err;
  }
  if (problem) notify('Draggle backup missing', problem);
}

function notify(subject, text) {
  const to = PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL');
  MailApp.sendEmail(to, subject, text + '\n\nHow the backups work: https://github.com/njdyson/Draggle/blob/main/DEPLOY.md#backups');
}
