const status = document.getElementById('status');
const form = document.getElementById('request');
const signin = document.getElementById('signin');
const account = document.getElementById('account');
const button = form.querySelector('button');

function identify() {
  form.hidden = true;
  signin.hidden = false;
  status.textContent = 'Identifícate con la cuenta cuyo archivo quieres eliminar.';
}

async function loadAccount() {
  try {
    const response = await fetch('/api/portal?action=deletion-account', { cache: 'no-store' });
    if (response.status === 401) return identify();
    if (!response.ok) throw new Error();
    account.textContent = (await response.json()).email;
    status.textContent = 'Comprueba la cuenta antes de confirmar.';
    form.hidden = false;
  } catch {
    status.textContent = 'No se pudo comprobar tu sesión. Recarga la página para volver a intentarlo.';
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!document.getElementById('confirm').checked || button.disabled) return;
  button.disabled = true;
  status.textContent = 'Enviando la solicitud…';
  try {
    const response = await fetch('/api/portal?action=request-deletion', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true, account: account.textContent })
    });
    if ([400,401,403].includes(response.status)) return identify();
    if (response.status === 404) {
      form.hidden = true;
      signin.hidden = false;
      status.textContent = 'No encontramos una cuenta de CarDayLog con esa identidad. Puedes elegir otra cuenta.';
      return;
    }
    if (response.status !== 202) throw new Error();
    const receipt = await response.json();
    form.hidden = true;
    status.textContent = 'Solicitud recibida el ' + new Date(receipt.requestedAt * 1000).toLocaleDateString('es-ES')
      + '. Referencia: ' + receipt.reference + '. Te confirmaremos la baja en ' + account.textContent + '.';
  } catch {
    status.textContent = 'No hemos podido confirmar la recepción. Puedes reintentar la misma solicitud.';
  } finally { button.disabled = false; }
});

loadAccount();
