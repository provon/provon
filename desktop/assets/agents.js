const els = {
  project: document.getElementById('project'),
  message: document.getElementById('message'),
  agents: document.getElementById('agents'),
  hint: document.getElementById('hint'),
  refresh: document.getElementById('refresh'),
  connect: document.getElementById('connect'),
  disconnect: document.getElementById('disconnect'),
};

const AGENT_LABELS = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  'deepseek-harness': 'DeepSeek Harness',
  opencode: 'OpenCode',
  pi: 'Pi',
};

const AGENT_ICONS = {
  'claude-code': {
    viewBox: '0 0 24 24',
    markup:
      '<path clip-rule="evenodd" d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z" fill="#D97757" fill-rule="evenodd"/>',
  },
  codex: {
    viewBox: '0 0 16 16',
    markup:
      '<path fill="url(#agent-codex-gradient)" d="M5.39.3a4.1 4.1 0 0 1 4.44.88h.04c.9-.23 1.86-.15 2.7.25l.05.01.1.06a4.1 4.1 0 0 1 2.1 4.69l.03.04a4.05 4.05 0 0 1 .26 5.35l-.11.16A4 4 0 0 1 13 13l-.03.04A4.04 4.04 0 0 1 9 16a4 4 0 0 1-2.85-1.18h-.05q-.51.15-1.07.12a4 4 0 0 1-3.16-1.6q-.2-.26-.37-.55a4.07 4.07 0 0 1-.34-2.95l-.02-.03A4 4 0 0 1 .01 7.28q-.05-.72.13-1.42A4.2 4.2 0 0 1 3 3l.02-.03A4.03 4.03 0 0 1 5.39.3m3.1 9.4a.57.57 0 0 0 0 1.13h3.23a.57.57 0 1 0 0-1.13zM4.84 5.54a.57.57 0 0 0-.98.56L5 8.08l-1.12 1.9a.57.57 0 0 0 .97.57l1.3-2.18a.6.6 0 0 0 0-.57z"/><defs><linearGradient id="agent-codex-gradient" x1="8" x2="8" y1="0" y2="16" gradientUnits="userSpaceOnUse"><stop stop-color="#B1A7FF"/><stop offset=".5" stop-color="#7A9DFF"/><stop offset="1" stop-color="#3941FF"/></linearGradient></defs>',
  },
  cursor: {
    viewBox: '0 0 24 24',
    markup:
      '<path fill="currentColor" fill-rule="evenodd" d="M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z"/>',
  },
  opencode: {
    viewBox: '0 0 24 24',
    markup:
      '<path d="M15.2 16.8H8.8v-6.4h6.4v6.4Z" fill="#CFCECD"/><path d="M15.2 7.2H8.8v9.6h6.4V7.2ZM18.4 20H5.6V4h12.8v16Z" fill="currentColor"/>',
  },
  pi: {
    viewBox: '0 0 24 24',
    markup:
      '<g transform="translate(2.4 2.4) scale(0.8)" fill="currentColor" fill-rule="evenodd"><path clip-rule="evenodd" d="M1 1h16.5v11H12v5.5H6.5V23H1V1zm5.5 5.5V12H12V6.5H6.5z"/><path d="M17.5 12H23v11h-5.5V12z"/></g>',
  },
  'deepseek-harness': {
    viewBox: '0 -49.62 377.1 377.1',
    markup:
      '<path fill="#4D6BFE" d="M373.15,23.32c-4-1.95-5.72,1.77-8.06,3.66-.79.62-1.47,1.43-2.14,2.14-5.85,6.26-12.67,10.36-21.57,9.86-13.04-.71-24.16,3.38-33.99,13.37-2.09-12.31-9.04-19.66-19.6-24.38-5.54-2.45-11.13-4.9-14.99-10.23-2.71-3.78-3.44-8-4.81-12.16-.85-2.51-1.72-5.09-4.6-5.52-3.13-.5-4.36,2.14-5.58,4.34-4.93,8.99-6.82,18.92-6.65,28.97.43,22.58,9.97,40.56,28.89,53.37,2.16,1.46,2.71,2.95,2.03,5.09-1.29,4.4-2.82,8.68-4.19,13.09-.85,2.82-2.14,3.44-5.15,2.2-10.39-4.34-19.37-10.76-27.29-18.55-13.46-13.02-25.63-27.41-40.81-38.67-3.57-2.64-7.12-5.09-10.81-7.41-15.49-15.07,2.03-27.45,6.08-28.9,4.25-1.52,1.47-6.79-12.23-6.73-13.69.06-26.24,4.65-42.21,10.76-2.34.93-4.79,1.61-7.32,2.14-14.5-2.73-29.55-3.35-45.29-1.58-29.62,3.32-53.28,17.34-70.68,41.28C1.29,88.2-3.63,120.88,2.39,155c6.33,35.91,24.64,65.68,52.8,88.94,29.18,24.1,62.8,35.91,101.15,33.65,23.29-1.33,49.23-4.46,78.48-29.24,7.38,3.66,15.12,5.12,27.97,6.23,9.89.93,19.41-.5,26.79-2.02,11.55-2.45,10.75-13.15,6.58-15.13-33.87-15.78-26.44-9.36-33.2-14.54,17.21-20.41,43.15-41.59,53.3-110.19.79-5.46.11-8.87,0-13.3-.06-2.67.54-3.72,3.61-4.03,8.48-.96,16.72-3.29,24.28-7.47,21.94-12,30.78-31.69,32.87-55.33.31-3.6-.06-7.35-3.86-9.24ZM181.96,235.97c-32.83-25.83-48.74-34.33-55.31-33.96-6.14.34-5.04,7.38-3.69,11.97,1.41,4.53,3.26,7.66,5.85,11.63,1.78,2.64,3.01,6.57-1.78,9.49-10.57,6.58-28.95-2.2-29.82-2.64-21.38-12.59-39.26-29.24-51.87-52.01-12.16-21.92-19.23-45.43-20.39-70.52-.31-6.08,1.47-8.22,7.49-9.3,7.92-1.46,16.11-1.77,24.03-.62,33.49,4.9,62.01,19.91,85.9,43.63,13.65,13.55,23.97,29.71,34.61,45.49,11.3,16.78,23.48,32.75,38.97,45.84,5.46,4.59,9.83,8.09,14,10.67-12.59,1.4-33.62,1.71-47.99-9.68ZM197.69,134.65c0-2.7,2.15-4.84,4.87-4.84.6,0,1.16.12,1.66.31.67.25,1.29.62,1.77,1.18.87.84,1.36,2.08,1.36,3.35,0,2.7-2.15,4.84-4.85,4.84s-4.81-2.14-4.81-4.84ZM246.55,159.77c-3.13,1.27-6.26,2.39-9.27,2.51-4.67.22-9.77-1.68-12.55-4-4.3-3.6-7.36-5.61-8.67-11.94-.54-2.7-.23-6.85.25-9.24,1.12-5.15-.12-8.44-3.74-11.44-2.96-2.45-6.7-3.1-10.82-3.1-1.54,0-2.95-.68-4-1.24-1.72-.87-3.13-3.01-1.78-5.64.43-.84,2.53-2.92,3.02-3.29,5.58-3.19,12.03-2.14,18,.25,5.54,2.26,9.71,6.42,15.72,12.28,6.16,7.1,7.26,9.09,10.76,14.39,2.76,4.19,5.29,8.47,7.01,13.37,1.04,3.04-.31,5.55-3.94,7.1Z"/>',
  },
};

const ICONS = {
  'check-circle': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  circle: '<circle cx="12" cy="12" r="10"/>',
  'circle-dot': '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="2"/>',
  'circle-alert':
    '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  folder:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
};

const state = {
  view: null,
  selected: new Set(),
  profiles: {},
  busy: false,
  loading: false,
  message: null,
  projectId: null,
  refreshPending: false,
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name] || '';
  return svg;
}

function agentIcon(agent) {
  const spec = AGENT_ICONS[agent];
  if (!spec) return null;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', spec.viewBox);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'agent-icon');
  svg.innerHTML = spec.markup;
  return svg;
}

function projectLabel(project) {
  if (!project) return '';
  return project.organizationName ? `${project.organizationName} / ${project.name}` : project.name;
}

function boundProject(projectId) {
  const project =
    state.view && state.view.projects
      ? state.view.projects.find((entry) => entry.id === projectId)
      : null;
  if (project) return { name: project.name, full: projectLabel(project), known: true };
  return { name: null, full: null, known: false };
}

function agentLabel(agent) {
  return AGENT_LABELS[agent] || agent;
}

function selectedProfile(agent) {
  if (!agent.profiles || agent.profiles.length === 0) return null;
  const chosen = state.profiles[agent.agent] || agent.profile;
  if (chosen && agent.profiles.some((entry) => entry.profile === chosen)) return chosen;
  return agent.profiles[0].profile;
}

function effectiveAgent(agent) {
  if (!agent.profiles || agent.profiles.length === 0) return agent;
  const profile = selectedProfile(agent);
  const entry =
    agent.profiles.find((candidate) => candidate.profile === profile) || agent.profiles[0];
  return {
    ...agent,
    profile,
    installed: entry.installed,
    projectId: entry.projectId,
    apiUrl: entry.apiUrl,
  };
}

function agentStatus(agent) {
  const label = agentLabel(agent.agent);
  if (!agent.detected) {
    return {
      text: 'Not found',
      tone: 'missing',
      icon: 'circle',
      title: `Install ${label}, then refresh.`,
    };
  }
  if (agent.installed && agent.projectId) {
    if (state.view && state.view.project && agent.projectId === state.view.project.id) {
      return {
        text: 'Connected',
        tone: 'ok',
        icon: 'check-circle',
        title: `Connected to ${projectLabel(state.view.project)}`,
      };
    }
    const bound = boundProject(agent.projectId);
    if (bound.known) {
      return {
        text: `Connected to ${bound.name}`,
        tone: 'ok',
        icon: 'check-circle',
        title: `Connected to ${bound.full}`,
      };
    }
    return {
      text: 'Connected to another project',
      tone: 'ok',
      icon: 'check-circle',
      title: `Project ${agent.projectId}`,
    };
  }
  if (agent.installed) {
    return {
      text: 'Installed',
      tone: 'off',
      icon: 'circle-dot',
      title: 'Installed, but the project target could not be read.',
    };
  }
  return {
    text: 'Not connected',
    tone: 'off',
    icon: 'circle',
    title: `Select ${label} to connect it.`,
  };
}

function setMessage(tone, text) {
  state.message = text ? { tone, text } : null;
}

function renderProject(view) {
  if (!view && state.message && state.message.tone === 'error') {
    els.project.className = 'project empty';
    els.project.replaceChildren();
    return;
  }
  let iconName = 'folder';
  let text = '';
  let empty = false;
  if (view && view.project) {
    text = projectLabel(view.project);
  } else if (view && view.signedOut) {
    iconName = 'circle-alert';
    text = 'Sign in to Provon';
    empty = true;
  } else if (view && view.workspaceError) {
    iconName = 'circle-alert';
    text = view.workspaceError;
    empty = true;
  } else {
    text = 'Open a project to connect';
    empty = true;
  }
  els.project.className = empty ? 'project empty' : 'project';
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = text;
  label.title = text;
  els.project.replaceChildren(icon(iconName), label);
}

function renderMessage() {
  els.message.replaceChildren();
  if (!state.message) {
    els.message.className = 'message';
    return;
  }
  els.message.className = `message visible ${state.message.tone}`;
  const iconName =
    state.message.tone === 'error'
      ? 'circle-alert'
      : state.message.tone === 'ok'
        ? 'check-circle'
        : 'info';
  const text = document.createElement('span');
  text.textContent = state.message.text;
  text.title = state.message.text;
  els.message.replaceChildren(icon(iconName), text);
}

function canConnect(view) {
  return Boolean(view && view.project && !view.signedOut && !view.workspaceError);
}

function hintText(view) {
  if (!view || state.busy) return '';
  const connected = view.agents.some((agent) => effectiveAgent(agent).installed);
  if (view.signedOut) {
    return connected ? 'Sign in to connect more agents.' : 'Sign in to Provon, then refresh.';
  }
  if (view.workspaceError) return 'Refresh to try again.';
  if (!view.project) {
    return connected
      ? 'Open a project in Provon to connect an agent.'
      : 'Open a project in Provon, then refresh.';
  }
  if (state.selected.size === 0) return 'Select an agent to connect or disconnect.';
  return '';
}

function renderHint(view) {
  els.hint.textContent = hintText(view);
}

function render() {
  document.body.dataset.busy = state.busy ? 'true' : 'false';
  const locked = state.busy || state.loading;
  const view = state.view;
  renderProject(view);
  renderMessage();
  renderHint(view);

  els.agents.replaceChildren();
  const failed = Boolean(state.message && state.message.tone === 'error');
  if (!view) {
    if (!failed) {
      const loading = document.createElement('div');
      loading.className = 'empty-state';
      loading.textContent = 'Loading agents…';
      els.agents.append(loading);
    }
  } else if (!view.agents.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No supported coding agents found on this computer.';
    els.agents.append(empty);
  } else {
    for (const agent of view.agents) {
      const current = effectiveAgent(agent);
      const row = document.createElement('div');
      row.className = agent.detected ? 'agent' : 'agent disabled';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.disabled = !agent.detected || locked || (!canConnect(view) && !current.installed);
      checkbox.checked = state.selected.has(agent.agent);
      checkbox.setAttribute('aria-label', `Select ${agentLabel(agent.agent)}`);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) state.selected.add(agent.agent);
        else state.selected.delete(agent.agent);
        state.message = null;
        render();
      });

      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = agentLabel(agent.agent);
      name.title = agentLabel(agent.agent);

      const status = agentStatus(current);
      const statusEl = document.createElement('span');
      statusEl.className = `status ${status.tone}`;
      statusEl.title = status.title || status.text;
      const statusText = document.createElement('span');
      statusText.textContent = status.text;
      statusEl.append(icon(status.icon), statusText);

      const logo = agentIcon(agent.agent);
      if (logo) row.append(checkbox, logo, name);
      else row.append(checkbox, name);

      if (agent.profiles && agent.profiles.length > 1) {
        const wrap = document.createElement('span');
        wrap.className = 'profile-select';
        const select = document.createElement('select');
        select.className = 'profile';
        select.disabled = locked;
        select.setAttribute('aria-label', `${agentLabel(agent.agent)} profile`);
        for (const entry of agent.profiles) {
          const option = document.createElement('option');
          option.value = entry.profile;
          option.textContent = entry.profile;
          select.append(option);
        }
        select.value = current.profile;
        select.addEventListener('change', () => {
          state.profiles[agent.agent] = select.value;
          render();
        });
        const chevron = icon('chevron-down');
        chevron.classList.add('profile-chevron');
        wrap.append(select, chevron);
        row.append(wrap);
      }
      row.append(statusEl);
      els.agents.append(row);
    }
  }

  const selected = [...state.selected];
  const detectedSelected = selected.filter((agent) => {
    const entry = view ? view.agents.find((candidate) => candidate.agent === agent) : null;
    return Boolean(entry && entry.detected);
  });
  const installedSelected = selected.filter((agent) => {
    const entry = view ? view.agents.find((candidate) => candidate.agent === agent) : null;
    return Boolean(entry && effectiveAgent(entry).installed);
  });

  els.connect.disabled = locked || !canConnect(view) || detectedSelected.length === 0;
  els.disconnect.disabled = locked || installedSelected.length === 0;
  els.refresh.disabled = locked;
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function applyView(view) {
  const nextProjectId = view.project ? view.project.id : null;
  if (nextProjectId !== state.projectId) {
    state.selected.clear();
    state.message = null;
  }
  const validProfiles = new Set();
  for (const agent of view.agents) {
    if (agent.profiles) {
      for (const entry of agent.profiles) validProfiles.add(`${agent.agent}:${entry.profile}`);
    }
  }
  for (const [agent, profile] of Object.entries(state.profiles)) {
    if (!validProfiles.has(`${agent}:${profile}`)) delete state.profiles[agent];
  }
  state.projectId = nextProjectId;
  state.view = view;
  for (const agentId of [...state.selected]) {
    const entry = view.agents.find((candidate) => candidate.agent === agentId);
    if (!entry || !entry.detected || (!canConnect(view) && !effectiveAgent(entry).installed)) {
      state.selected.delete(agentId);
    }
  }
}

function flushRefresh() {
  if (!state.refreshPending || state.busy || state.loading) return;
  state.refreshPending = false;
  void load(false, true);
}

async function load(showBusy, preserveMessage = false) {
  if (state.loading) {
    state.refreshPending = true;
    return;
  }
  if (showBusy) {
    if (state.busy) return;
    state.busy = true;
    if (!preserveMessage) setMessage(null, null);
  }
  state.loading = true;
  render();
  let result;
  try {
    result = await window.provonLocal.agents.getState();
  } catch (error) {
    result = { ok: false, error: errorMessage(error) };
  }
  state.loading = false;
  if (showBusy) state.busy = false;
  if (result && result.ok) {
    applyView(result.view);
    if (!preserveMessage) setMessage(null, null);
  } else {
    setMessage('error', (result && result.error) || 'Could not read agent connections.');
  }
  render();
  flushRefresh();
}

els.refresh.addEventListener('click', () => {
  void load(true);
});

els.connect.addEventListener('click', async () => {
  const projectRef = state.view && state.view.project ? state.view.project.id : null;
  const selected = [...state.selected].filter((agent) => {
    const entry = state.view
      ? state.view.agents.find((candidate) => candidate.agent === agent)
      : null;
    return Boolean(entry && entry.detected);
  });
  if (!selected.length || !projectRef || state.busy || state.loading) return;
  const profiles = {};
  for (const agent of selected) {
    const entry = state.view.agents.find((candidate) => candidate.agent === agent);
    if (entry && entry.profiles && entry.profiles.length) {
      profiles[agent] = selectedProfile(entry);
    }
  }
  state.busy = true;
  setMessage('info', 'Connecting…');
  render();
  let result;
  try {
    result = await window.provonLocal.agents.connect(selected, projectRef, profiles);
  } catch (error) {
    result = { ok: false, error: errorMessage(error) };
  }
  state.busy = false;
  if (result && result.ok) {
    applyView(result.view);
    state.selected.clear();
    setMessage('ok', 'Connected.');
  } else {
    setMessage('error', (result && result.error) || 'Could not connect the selected agents.');
  }
  render();
  flushRefresh();
});

els.disconnect.addEventListener('click', async () => {
  const projectRef = state.view && state.view.project ? state.view.project.id : null;
  const selected = [...state.selected].filter((agent) => {
    const entry = state.view
      ? state.view.agents.find((candidate) => candidate.agent === agent)
      : null;
    return Boolean(entry && effectiveAgent(entry).installed);
  });
  if (!selected.length || state.busy || state.loading) return;
  const profiles = {};
  for (const agent of selected) {
    const entry = state.view.agents.find((candidate) => candidate.agent === agent);
    if (entry && entry.profiles && entry.profiles.length) {
      profiles[agent] = selectedProfile(entry);
    }
  }
  state.busy = true;
  setMessage('info', 'Disconnecting…');
  render();
  let result;
  try {
    result = await window.provonLocal.agents.disconnect(selected, projectRef, profiles);
  } catch (error) {
    result = { ok: false, error: errorMessage(error) };
  }
  state.busy = false;
  if (result && result.ok) {
    applyView(result.view);
    state.selected.clear();
    setMessage('ok', 'Disconnected.');
  } else {
    setMessage('error', (result && result.error) || 'Could not disconnect the selected agents.');
  }
  render();
  flushRefresh();
});

const onRefresh = window.provonLocal.agents.onRefresh;
if (typeof onRefresh === 'function') {
  onRefresh(() => {
    if (state.busy || state.loading) {
      state.refreshPending = true;
      return;
    }
    void load(false, true);
  });
}

void load(false);
