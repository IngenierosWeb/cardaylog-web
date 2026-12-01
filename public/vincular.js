const byId = id => document.getElementById(id);
const form = byId('lookup');
const input = byId('pair-code');
const login = byId('login');
const review = byId('review');
const confirm = byId('confirm');
const status = byId('status');
const storeKey = 'cardaylog.pairing';
let reviewedCode = '';

function normalize(value) {
  const code = (value || '').replace(/[\s-]/g, '').toUpperCase();
  return /^[A-Z0-9]{8}$/.test(code) ? code : '';
}

// Keep only the human-readable comparison code in this tab across Google login.
function remember(code) {
  try {
    if (code) sessionStorage.setItem(storeKey, JSON.stringify({ code, until: Date.now() + 600000 }));
    else sessionStorage.removeItem(storeKey);
  } catch { /* Manual code entry works when sessionStorage is unavailable. */ }
}

function recalled() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storeKey));
    return saved?.until > Date.now() ? normalize(saved.code) : '';
  } catch { return ''; }
}

const format = code => code.slice(0, 4) + '-' + code.slice(4);
const errors = {
  400: 'El código no es válido. Comprueba los ocho caracteres en tu móvil.',
  403: 'Esta cuenta no puede vincular el móvil a este archivo. Comprueba la cuenta de Google.',
  404: 'El código ha caducado o no existe. Solicita otro en la app.',
  409: 'La solicitud tiene un conflicto. Comprueba el estado de la cuenta en el móvil.',
  410: 'La solicitud ha caducado. Solicita otro código en la app.',
  429: 'Demasiados intentos. Espera un momento antes de volver a probar.'
};

function showEntry(message) {
  reviewedCode = '';
  review.hidden = true;
  login.hidden = true;
  form.hidden = false;
  status.textContent = message;
}

async function submit(operation, code) {
  form.querySelector('button').disabled = true;
  input.disabled = true;
  confirm.disabled = true;
  byId('cancel').disabled = true;
  status.textContent = operation === 'review' ? 'Comprobando código…' : 'Confirmando vinculación…';
  try {
    const result = await fetch('/api/portal?action=pair-' + operation, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userCode: code })
    });
    if (result.status === 401) {
      showEntry('Identifícate con la cuenta propietaria de tu archivo.');
      form.hidden = true;
      login.hidden = false;
      return;
    }
    if (!result.ok) {
      showEntry(errors[result.status] || 'No se ha podido comprobar la solicitud. Puedes volver a intentarlo.');
      if (result.status === 403) login.hidden = false;
      if (result.status === 404 || result.status === 410) remember('');
      return;
    }
    const data = await result.json();
    form.hidden = true;
    login.hidden = true;
    if (operation === 'confirm') {
      if (data.status !== 'linked') throw new Error('Unconfirmed');
      review.hidden = true;
      reviewedCode = '';
      remember('');
      status.textContent = 'Vinculación autorizada. Vuelve a la app CarDayLog para completar la conexión.';
      return;
    }
    if (data.userCode !== code) throw new Error('Unexpected code');
    reviewedCode = code;
    byId('display-code').textContent = format(code);
    byId('identity').textContent = data.account ? 'Cuenta de Google: ' + data.account : 'Cuenta de Google identificada.';
    status.textContent = 'Solicitud encontrada. Confirma la vinculación desde esta pantalla.';
    review.hidden = false;
  } catch {
    showEntry('No se pudo completar la comprobación. Revisa la conexión y vuelve a intentar con el código del móvil.');
  } finally {
    form.querySelector('button').disabled = false;
    input.disabled = false;
    confirm.disabled = false;
    byId('cancel').disabled = false;
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  const code = normalize(input.value);
  if (!code) {
    status.textContent = errors[400];
    input.focus();
    return;
  }
  remember(code);
  submit('review', code);
});
confirm.addEventListener('click', () => { if (reviewedCode) submit('confirm', reviewedCode); });
byId('cancel').addEventListener('click', () => {
  remember('');
  input.value = '';
  showEntry('Vinculación cancelada en este navegador. Puedes cerrar esta página.');
  form.hidden = true;
});

async function loadDevices() {
  const label = byId('device-status');
  const devices = byId('devices');
  const manage = byId('manage');
  manage.disabled = true;
  devices.replaceChildren();
  label.textContent = 'Consultando móviles…';
  try {
    const result = await fetch('/api/portal?action=pair-devices');
    if (!result.ok) {
      label.textContent = result.status === 401 ? 'Identifícate con Google para consultar tus móviles.' :
        result.status === 403 ? 'Solo el propietario puede gestionar los móviles.' : 'No se ha podido cargar la lista de móviles.';
      if (result.status === 401) login.hidden = false;
      return;
    }
    const rows = (await result.json()).devices;
    label.textContent = rows.length ? 'Móviles con acceso a tu archivo' : 'Aún no hay móviles vinculados desde esta pantalla.';
    for (const { producerId, linkedAt } of rows) {
      const row = document.createElement('li');
      const name = 'Android · ' + producerId.slice(-8);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'quiet';
      remove.textContent = 'Revocar acceso';
      remove.addEventListener('click', async () => {
        if (!window.confirm('¿Revocar la sincronización de ' + name + '? Los datos ya archivados se conservarán.')) return;
        remove.disabled = true;
        try {
          const result = await fetch('/api/portal?action=pair-revoke', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ producerId })
          });
          if (!result.ok) throw new Error('Rejected');
          await loadDevices();
          label.textContent = 'Acceso del móvil revocado.';
        } catch { label.textContent = 'No se ha podido confirmar la revocación.'; }
        finally { remove.disabled = false; }
      });
      row.append(name + ' · vinculado el ' + new Date(linkedAt * 1000).toLocaleDateString('es-ES') + ' ', remove);
      devices.append(row);
    }
  } catch { label.textContent = 'No se ha podido cargar la lista de móviles.'; }
  finally { manage.disabled = false; }
}
byId('manage').addEventListener('click', loadDevices);

const url = new URL(location.href);
const supplied = new URLSearchParams(url.hash.slice(1)).get('code');
const code = supplied === null ? recalled() : normalize(supplied);
const access = url.searchParams.get('access');
if (url.hash || url.search) history.replaceState(null, '', '/vincular.html');
if (code) {
  remember(code);
  input.value = format(code);
}
if (['cancelled', 'expired', 'retry'].includes(access)) {
  showEntry(access === 'cancelled' ? 'Se ha cancelado el acceso con Google.' : 'Vuelve a iniciar sesión para comprobar el código.');
  login.hidden = false;
} else if (code) {
  submit('review', code);
} else {
  showEntry(supplied ? errors[400] : 'Introduce el código de ocho caracteres que ves en el móvil.');
}
