const form = document.getElementById('form');
const workbench = document.getElementById('workbench');
const api = document.getElementById('api');
const override = document.getElementById('override');
const error = document.getElementById('error');
const save = document.getElementById('save');
const reset = document.getElementById('reset');
const cancel = document.getElementById('cancel');

let busy = false;
let currentState = null;

function setBusy(value) {
  busy = value;
  for (const control of [workbench, api, save, reset, cancel]) control.disabled = value;
}

function showError(message) {
  error.textContent = message || '';
  error.hidden = !message;
}

function sourceLabel(source) {
  return source === 'cli' ? 'a command-line flag' : 'an environment variable';
}

function hasOverride(state) {
  return Boolean(state && (state.overrides.workbench || state.overrides.api));
}

function showOverride(state) {
  const lines = [];
  if (state.overrides.workbench) {
    lines.push(
      `Workbench URL is overridden by ${sourceLabel(state.overrides.workbench)} (${state.effective.workbench}).`,
    );
  }
  if (state.overrides.api) {
    lines.push(
      `API URL is overridden by ${sourceLabel(state.overrides.api)} (${state.effective.api}).`,
    );
  }
  override.textContent = lines.length
    ? `${lines.join(' ')} Saved settings apply when the override is removed.`
    : '';
  override.hidden = lines.length === 0;
}

async function load() {
  let result;
  try {
    result = await window.provonLocal.remote.get();
  } catch (caught) {
    result = { ok: false, error: caught instanceof Error ? caught.message : String(caught) };
  }
  if (!result || result.ok !== true) {
    showError((result && result.error) || 'Could not load server settings.');
    return;
  }
  currentState = result.state;
  workbench.value = currentState.saved.workbenchUrl || '';
  workbench.placeholder = currentState.defaults.workbench;
  api.value = currentState.saved.apiUrl || '';
  api.placeholder = 'Same as the Workbench URL';
  showOverride(currentState);
}

async function apply(action) {
  if (busy) return;
  setBusy(true);
  showError('');
  let result;
  try {
    result = await action();
  } catch (caught) {
    result = { ok: false, error: caught instanceof Error ? caught.message : String(caught) };
  }
  setBusy(false);
  if (!result || result.ok !== true) {
    if (result && result.cancelled) return;
    showError((result && result.error) || 'Could not save server settings.');
    return;
  }
  if (result.applied) {
    void window.provonLocal.remote.close();
    return;
  }
  if (hasOverride(currentState)) {
    showOverride(currentState);
    return;
  }
  void window.provonLocal.remote.close();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  void apply(() =>
    window.provonLocal.remote.save({
      workbenchUrl: workbench.value.trim(),
      apiUrl: api.value.trim(),
    }),
  );
});

reset.addEventListener('click', () => {
  void apply(() => window.provonLocal.remote.reset());
});

cancel.addEventListener('click', () => {
  if (busy) return;
  void window.provonLocal.remote.close();
});

void load();
