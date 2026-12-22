const title = document.getElementById('title');
const message = document.getElementById('message');
const spinner = document.getElementById('spinner');
const retry = document.getElementById('retry');
const copy = document.getElementById('copy');
const back = document.getElementById('back');

function render(status) {
  const state = status && status.state ? status.state : 'waiting';
  if (state === 'waiting') {
    title.textContent = 'Waiting for your browser';
    message.textContent =
      status.message ||
      'Finish signing in in your browser. This window will continue automatically.';
    retry.textContent = 'Open browser again';
    retry.hidden = false;
    copy.hidden = false;
    copy.textContent = 'Copy sign-in link';
    back.textContent = 'Cancel sign-in';
    spinner.hidden = false;
  } else if (state === 'error') {
    title.textContent = 'Sign in did not complete';
    message.textContent = status.message || 'Try again, or go back to sign in.';
    retry.textContent = 'Try again';
    retry.hidden = false;
    copy.hidden = true;
    back.textContent = 'Back to sign in';
    spinner.hidden = true;
  } else {
    title.textContent = 'Sign in to Provon';
    message.textContent =
      status && status.message ? status.message : 'Sign in here or continue in your browser.';
    retry.textContent = 'Continue in browser';
    retry.hidden = false;
    copy.hidden = true;
    back.textContent = 'Back to sign in';
    spinner.hidden = true;
  }
}

window.provonLocal.onAuthStatus(render);
window.provonLocal
  .authState()
  .then(render)
  .catch(() => render({ state: 'waiting' }));

retry.addEventListener('click', () => {
  retry.disabled = true;
  window.provonLocal
    .signIn()
    .catch(() => {})
    .finally(() => {
      retry.disabled = false;
    });
});

copy.addEventListener('click', () => {
  copy.disabled = true;
  window.provonLocal
    .copyLink()
    .then((result) => {
      copy.textContent = result && result.ok ? 'Link copied' : 'Could not copy link';
    })
    .catch(() => {
      copy.textContent = 'Could not copy link';
    })
    .finally(() => {
      copy.disabled = false;
      setTimeout(() => {
        if (!copy.hidden) copy.textContent = 'Copy sign-in link';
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
