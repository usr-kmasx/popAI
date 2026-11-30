'use strict';

(() => {
  const control = document.querySelector('.chat-control');
  const toggle = document.querySelector('#chat-toggle');
  const menu = document.querySelector('#chat-menu');
  const list = document.querySelector('#chat-list');
  const dialog = document.querySelector('#chat-dialog');
  const title = document.querySelector('#chat-title');
  const log = document.querySelector('#chat-messages');
  const status = document.querySelector('#chat-status');
  const input = document.querySelector('#chat-input');
  const send = document.querySelector('#chat-send');
  const thinkingToggle = document.querySelector('#chat-thinking');
  const thinkingKey = 'popai.chat.thinking';
  const storageKey = 'popai.chats.v1';

  let chats = [];
  let thinking = false;
  try {
    thinking = localStorage.getItem(thinkingKey) === 'true';
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(saved)) {
      chats = saved.filter(chat => typeof chat?.title === 'string' && Array.isArray(chat.messages)
        && chat.messages.every(message => typeof message?.content === 'string'
          && ['user', 'assistant'].includes(message.role))).slice(0, 20);
    }
  } catch {}
  let current = null;
  let pending = null;

  function showMenu(open) {
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) setEnhanceOptions(false);
  }

  function renderList() {
    list.replaceChildren();
    for (const chat of chats) {
      const row = document.createElement('div');
      row.className = 'chat-list-row';
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = chat.title;
      button.addEventListener('click', () => openChat(chat));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'chat-delete';
      remove.setAttribute('aria-label', 'Delete chat: ' + chat.title);
      remove.disabled = pending?.chat === chat;
      remove.title = remove.disabled ? 'Wait for the chat response to finish' : 'Delete chat';
      remove.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5"/></svg>';
      remove.addEventListener('click', () => {
        if (pending?.chat === chat) return;
        const remaining = chats.filter(item => item !== chat);
        try {
          localStorage.setItem(storageKey, JSON.stringify(remaining));
        } catch {
          // Leave the list consistent with what will be restored on reload.
          remove.title = 'Could not delete this chat. Try again.';
          return;
        }
        if (current === chat) current = null;
        chats = remaining;
        const index = [...list.children].indexOf(row);
        renderList();
        (list.children[Math.min(index, list.children.length - 1)]?.querySelector('.chat-delete')
          || document.querySelector('#chat-new')).focus();
      });
      row.append(button, remove);
      list.append(row);
    }
    list.hidden = !chats.length;
  }

  function appendThought(message, open = false) {
    const details = document.createElement('details');
    details.className = 'chat-thought';
    details.open = open;
    const summary = document.createElement('summary');
    summary.textContent = 'Thinking';
    const text = document.createElement('p');
    text.textContent = message;
    details.append(summary, text);
    log.append(details);
    return details;
  }

  function renderConversation() {
    title.textContent = current.title;
    log.replaceChildren();
    const messages = pending?.chat === current
      ? [...current.messages, {role: 'user', content: pending.question}]
      : current.messages;
    for (const {role, content, thought} of messages) {
      if (role === 'assistant' && typeof thought === 'string' && thought.trim()) appendThought(thought);
      const bubble = document.createElement('p');
      bubble.className = 'chat-message ' + role;
      bubble.textContent = content;
      log.append(bubble);
    }
    if (pending?.chat === current) {
      pending.thoughtNode = pending.thought
        ? appendThought(pending.thought, pending.thoughtNode?.open ?? true)
        : null;
    }
    log.scrollTop = log.scrollHeight;
  }

  function showStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function resizeChatInput() {
    input.style.height = 'auto';
    const border = input.offsetHeight - input.clientHeight;
    input.style.height = (input.scrollHeight + border) + 'px';
  }

  input.addEventListener('input', resizeChatInput);

  function openChat(chat) {
    showMenu(false);
    current = chat;
    input.value = '';
    renderConversation();
    showStatus(pending?.chat === current ? 'Waiting for a reply…' : '');
    if (!dialog.open) dialog.showModal();
    resizeChatInput();
    input.focus();
  }

  function contextFor(chat, question) {
    const context = chat.messages.slice(-12);
    let size = question.length + context.reduce((total, message) => total + message.content.length, 0);
    while (size > 6000 && context.length >= 2) {
      const [first, second] = context.splice(0, 2);
      size -= first.content.length + second.content.length;
    }
    return [...context.map(({role, content}) => ({role, content})), {role: 'user', content: question}];
  }

  async function requestReply(messages, turn) {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({messages, thinking: turn.thinking, request_id: turn.id}),
      signal: turn.controller.signal,
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || 'Could not contact the local chat.');
    }
    let reply = '';
    let complete = false;
    function accept(line) {
      if (!line.trim()) return;
      const event = JSON.parse(line);
      if (event.error) throw new Error(event.error);
      if (event.phase === 'chat' && turn.thinking && typeof event.thought === 'string') {
        turn.thought += event.thought;
        if (current === turn.chat) {
          if (!turn.thoughtNode) {
            turn.thoughtNode = appendThought(turn.thought, true);
            log.scrollTop = log.scrollHeight;
          } else {
            turn.thoughtNode.lastElementChild.textContent = turn.thought;
          }
          showStatus('Thinking…');
        }
      }
      if (typeof event.text === 'string') reply = event.text;
      if (event.state === 'done') complete = true;
    }
    let buffer = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      for (const line of lines) accept(line);
    }
    accept(buffer);
    if (!complete || !reply.trim()) throw new Error('The chat response did not finish. Try again.');
    return reply;
  }

  control.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'touch') showMenu(true);
  });
  control.addEventListener('pointerleave', () => {
    if (!menu.contains(document.activeElement)) showMenu(false);
  });
  control.addEventListener('focusout', event => {
    if (!control.contains(event.relatedTarget)) showMenu(false);
  });
  control.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || menu.hidden) return;
    event.preventDefault();
    showMenu(false);
    toggle.focus();
  });
  document.addEventListener('pointerdown', event => {
    if (!control.contains(event.target)) showMenu(false);
  });
  document.querySelector('#enhance-control').addEventListener('pointerenter', () => showMenu(false));
  toggle.addEventListener('click', () => {
    showMenu(true);
    menu.querySelector('button').focus();
  });
  document.querySelector('#chat-new').addEventListener('click', () => openChat({title: 'New chat', messages: []}));
  document.querySelector('#chat-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => toggle.focus());
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) document.querySelector('#chat-form').requestSubmit();
  });

  function updateThinkingToggle() {
    thinkingToggle.setAttribute('aria-pressed', String(thinking));
    thinkingToggle.title = thinking ? 'Thinking on' : 'Thinking off';
  }

  thinkingToggle.addEventListener('click', () => {
    thinking = !thinking;
    updateThinkingToggle();
    try { localStorage.setItem(thinkingKey, String(thinking)); } catch {}
  });

  function setSendMode(stoppingAvailable) {
    const label = stoppingAvailable ? 'Stop response' : 'Send message';
    send.type = stoppingAvailable ? 'button' : 'submit';
    send.setAttribute('aria-label', label);
    send.title = label;
  }

  send.addEventListener('click', async () => {
    const turn = pending;
    if (!turn || turn.stopping) return;
    turn.stopping = true;
    send.disabled = true;
    if (current === turn.chat) showStatus('Stopping…');
    try {
      await fetch('/api/chat/' + turn.id + '/cancel', {method: 'POST'});
    } catch {
      // Closing the response stream also causes the server to release the request.
    } finally {
      turn.controller.abort();
    }
  });

  document.querySelector('#chat-form').addEventListener('submit', async event => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question || pending) return;
    const chat = current;
    const turn = {
      chat, question, thinking, thought: '', thoughtNode: null,
      id: crypto.randomUUID().replaceAll('-', ''), controller: new AbortController(), stopping: false,
    };
    pending = turn;
    renderList();
    input.value = '';
    resizeChatInput();
    setSendMode(true);
    renderConversation();
    showStatus('Waiting for a reply…');
    let errorMessage = '';
    try {
      const reply = await requestReply(contextFor(chat, question), turn);
      if (turn.stopping) throw new Error('Stopped.');
      if (!chat.messages.length) chat.title = question.replace(/\s+/g, ' ').slice(0, 56);
      chat.messages.push({role: 'user', content: question}, {role: 'assistant', content: reply, ...(turn.thought.trim() && {thought: turn.thought})});
      chat.messages = chat.messages.slice(-40);
      chats = [chat, ...chats.filter(item => item !== chat)].slice(0, 20);
      try { localStorage.setItem(storageKey, JSON.stringify(chats)); }
      catch { errorMessage = 'Chat history could not be saved in this browser.'; }
    } catch (error) {
      errorMessage = turn.stopping ? 'Stopped.' : error.message;
      if (current === chat && !input.value) {
        input.value = question;
        if (dialog.open) resizeChatInput();
      }
    } finally {
      pending = null;
      renderList();
      setSendMode(false);
      send.disabled = false;
      if (current === chat) {
        renderConversation();
        showStatus(errorMessage);
      }
    }
  });

  updateThinkingToggle();
  renderList();
})();
