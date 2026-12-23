const title = document.getElementById('title');
const message = document.getElementById('message');
const retry = document.getElementById('retry');
const reopen = document.getElementById('reopen');
const copy = document.getElementById('copy');
const copyLabel = document.getElementById('copy-label');
const back = document.getElementById('back');
const fallback = document.getElementById('fallback');

const COPY_LABEL = 'Copy sign-in link';

function render(status) {
  const state = status && status.state ? status.state : 'waiting';
  document.documentElement.dataset.authState = state;
  if (state === 'waiting') {
    title.textContent = status.provider
      ? `Sign in with ${status.provider} in your browser`
      : 'Continue in your browser';
    message.textContent = status.message || 'This window will continue automatically.';
    retry.hidden = true;
    back.hidden = false;
    back.className = 'pill outline';
    back.textContent = 'Cancel sign-in';
    fallback.hidden = false;
    copyLabel.textContent = COPY_LABEL;
  } else if (state === 'error') {
    title.textContent = 'Sign in did not complete';
    message.textContent = status.message || 'Try again, or go back to sign in.';
    retry.hidden = false;
    retry.className = 'pill primary';
    retry.textContent = 'Try again';
    back.hidden = false;
    back.className = 'quiet';
    back.textContent = 'Back to sign in';
    fallback.hidden = true;
  } else {
    title.textContent = 'Sign in to Provon';
    message.textContent =
      status && status.message ? status.message : 'Sign in here or continue in your browser.';
    retry.hidden = false;
    retry.className = 'pill primary';
    retry.textContent = 'Continue in browser';
    back.hidden = false;
    back.className = 'quiet';
    back.textContent = 'Back to sign in';
    fallback.hidden = true;
  }
}

window.provonLocal.onAuthStatus(render);
window.provonLocal
  .authState()
  .then(render)
  .catch(() => render({ state: 'waiting' }));

function bindSignIn(button) {
  button.addEventListener('click', () => {
    button.disabled = true;
    window.provonLocal
      .signIn()
      .catch(() => {})
      .finally(() => {
        button.disabled = false;
      });
  });
}

bindSignIn(retry);
bindSignIn(reopen);

copy.addEventListener('click', () => {
  copy.disabled = true;
  window.provonLocal
    .copyLink()
    .then((result) => {
      copyLabel.textContent = result && result.ok ? 'Link copied' : 'Could not copy link';
    })
    .catch(() => {
      copyLabel.textContent = 'Could not copy link';
    })
    .finally(() => {
      copy.disabled = false;
      setTimeout(() => {
        if (!fallback.hidden) copyLabel.textContent = COPY_LABEL;
      }, 2000);
    });
});

back.addEventListener('click', () => {
  back.disabled = true;
  window.provonLocal
    .authBack()
    .catch(() => {})
    .finally(() => {
      back.disabled = false;
    });
});
