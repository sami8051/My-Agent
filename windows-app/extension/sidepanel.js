(() => {
  const messagesEl = document.getElementById('messages');
  const statusEl = document.getElementById('status');
  const form = document.getElementById('composer');
  const input = document.getElementById('input');
  const askPageBtn = document.getElementById('ask-page');

  let lastKey = '';

  function render(state) {
    const connected = Boolean(state.connected);
    statusEl.textContent = connected
      ? 'Connected'
      : state.disconnectedByUser
        ? 'Disconnected'
        : 'Not connected';
    statusEl.className = connected ? 'status on' : 'status';
    const chat = Array.isArray(state.chat) ? state.chat : [];
    const key = JSON.stringify([chat.length, chat.at(-1)?.at, chat.at(-1)?.text, connected]);
    if (key === lastKey) return;
    lastKey = key;
    messagesEl.textContent = '';
    if (!chat.length) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'Ask My Agent here. Use the right-click menu to ask about this page or the selection.';
      messagesEl.appendChild(empty);
      return;
    }
    for (const message of chat.slice(-30)) {
      const item = document.createElement('div');
      item.className = `msg ${message.role === 'you' ? 'you' : message.role === 'note' ? 'note' : 'agent'}`;
      item.textContent = message.text;
      messagesEl.appendChild(item);
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function refresh() {
    chrome.runtime.sendMessage({ type: 'sidepanel_state' }, (state) => {
      if (state) render(state);
    });
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    chrome.runtime.sendMessage({ type: 'sidepanel_ask', text }, () => refresh());
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  askPageBtn.addEventListener('click', () => {
    const text = input.value.trim() || 'Ask about this page';
    input.value = '';
    chrome.runtime.sendMessage({ type: 'sidepanel_ask_page', text }, () => refresh());
  });

  refresh();
  setInterval(refresh, 1000);
})();
