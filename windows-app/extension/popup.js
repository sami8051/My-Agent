(() => {
  const dot = document.getElementById('dot');
  const statusEl = document.getElementById('status');
  const detailEl = document.getElementById('detail');
  const pageEl = document.getElementById('page');
  const stopBtn = document.getElementById('stop');
  const toggleBtn = document.getElementById('toggle');
  const stepsEl = document.getElementById('steps');
  const stepsEmpty = document.getElementById('steps-empty');
  const attachedEl = document.getElementById('attached');
  const attachInput = document.getElementById('attach-input');
  const detachBtn = document.getElementById('detach');

  let current = {
    connected: false,
    disconnectedByUser: false,
    activeTab: null,
    steps: [],
    currentStep: null,
    attached: null,
  };

  function formatTime(at) {
    try {
      return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return '';
    }
  }

  function render(state) {
    current = { ...current, ...state };
    const working = current.currentStep !== null && current.currentStep !== undefined;
    dot.className = working ? 'dot working' : current.connected ? 'dot on' : 'dot';
    statusEl.textContent = working
      ? 'Working…'
      : current.connected
        ? 'Connected'
        : current.disconnectedByUser
          ? 'Disconnected'
          : 'Not connected';
    if (current.activeTab) {
      const title = current.activeTab.title ? `${current.activeTab.title} — ` : '';
      pageEl.textContent = `${title}${current.activeTab.host || current.activeTab.url || ''}`;
    } else {
      pageEl.textContent = 'No page right now.';
    }
    detailEl.textContent = current.connected
      ? 'Connected to My Agent. Local and private network addresses are always blocked.'
      : current.disconnectedByUser
        ? 'Select Reconnect to connect again.'
        : 'Open My Agent on this PC';
    stopBtn.hidden = !(current.activeTab || working);
    toggleBtn.textContent = current.connected || current.disconnectedByUser ? 'Disconnect' : 'Reconnect';
    if (current.connected && !current.disconnectedByUser) toggleBtn.textContent = 'Disconnect';
    else toggleBtn.textContent = 'Reconnect';
    const list = Array.isArray(current.steps) ? current.steps.slice(-5) : [];
    stepsEl.textContent = '';
    stepsEmpty.hidden = list.length > 0;
    for (const step of list) {
      const item = document.createElement('li');
      const time = formatTime(step.at);
      item.textContent = `${time ? `${time} ` : ''}${step.label || step.action || 'step'}`;
      if (step.ok === true) item.classList.add('ok');
      else if (step.ok === false) item.classList.add('fail');
      stepsEl.appendChild(item);
    }
    if (current.attached?.name) {
      attachedEl.textContent = `${current.attached.name}${current.attached.size ? ` (${Math.max(1, Math.round(current.attached.size / 1024))} KB)` : ''}`;
      detachBtn.hidden = false;
    } else {
      attachedEl.textContent = 'No file attached.';
      detachBtn.hidden = true;
    }
  }

  function refresh() {
    chrome.runtime.sendMessage({ type: 'popup_status' }, (state) => {
      if (state) render(state);
    });
  }

  refresh();
  const timer = setInterval(refresh, 1200);
  window.addEventListener('unload', () => clearInterval(timer));

  stopBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'popup_stop' }, () => {
      refresh();
    });
  });

  toggleBtn.addEventListener('click', () => {
    const type = current.connected ? 'popup_disconnect' : 'popup_reconnect';
    chrome.runtime.sendMessage({ type }, () => {
      setTimeout(refresh, 300);
    });
  });

  attachInput.addEventListener('change', () => {
    const file = attachInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      const comma = text.indexOf(',');
      const data = comma >= 0 ? text.slice(comma + 1) : '';
      chrome.runtime.sendMessage(
        {
          type: 'popup_attach',
          file: { name: file.name, type: file.type || 'application/octet-stream', size: file.size, data },
        },
        () => {
          attachInput.value = '';
          refresh();
        },
      );
    };
    reader.readAsDataURL(file);
  });

  detachBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'popup_detach' }, () => refresh());
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') window.close();
  });
})();
