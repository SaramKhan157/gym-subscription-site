(() => {
  const initialByPath = {
    '/': {
      greeting: 'Hi, I am the Ironline assistant. I can help with memberships, classes, hours, and guest passes.',
      suggestions: ['Memberships', 'Classes', 'Hours', 'Contact'],
    },
    '/signup': {
      greeting: 'Need a hand before checkout? I can explain memberships, cancellations, and what happens after you join.',
      suggestions: ['Memberships', 'Can I cancel anytime?', 'Do you offer a free trial?'],
    },
    '/login': {
      greeting: 'I can help with logging in, memberships, and how to contact the team if you get stuck.',
      suggestions: ['How do I sign up?', 'Memberships', 'Contact'],
    },
    '/blog': {
      greeting: 'Looking for something specific? I can help with memberships, classes, or point you back to the main site.',
      suggestions: ['Memberships', 'Classes', 'Contact'],
    },
  };

  const path = window.location.pathname;
  const config = initialByPath[path] || {
    greeting: 'Hi, I am the Ironline assistant. Ask me about memberships, classes, opening hours, or contact details.',
    suggestions: ['Memberships', 'Classes', 'Hours', 'Contact'],
  };

  const root = document.createElement('div');
  root.className = 'chatbot-shell';
  root.innerHTML = `
    <button class="chatbot-launcher" type="button" aria-expanded="false" aria-controls="chatbot-panel">
      <span class="chatbot-launcher-dot"></span>
      Chat with us
    </button>
    <section class="chatbot-panel" id="chatbot-panel" hidden>
      <div class="chatbot-header">
        <div>
          <strong>Ironline Assistant</strong>
          <p>Customer support, right here.</p>
        </div>
        <div class="chatbot-header-actions">
          <button class="chatbot-minimize" type="button" aria-label="Minimize chat">-</button>
          <button class="chatbot-close" type="button" aria-label="Close chat">×</button>
        </div>
      </div>
      <div class="chatbot-messages" aria-live="polite"></div>
      <div class="chatbot-suggestions"></div>
      <form class="chatbot-form">
        <input class="chatbot-input" type="text" placeholder="Ask about memberships, classes, hours..." aria-label="Chat message" />
        <button class="chatbot-send" type="submit">Send</button>
      </form>
    </section>
  `;

  document.body.appendChild(root);

  const launcher = root.querySelector('.chatbot-launcher');
  const panel = root.querySelector('.chatbot-panel');
  const minimizeButton = root.querySelector('.chatbot-minimize');
  const closeButton = root.querySelector('.chatbot-close');
  const messages = root.querySelector('.chatbot-messages');
  const suggestions = root.querySelector('.chatbot-suggestions');
  const form = root.querySelector('.chatbot-form');
  const input = root.querySelector('.chatbot-input');

  const appendMessage = (text, role) => {
    const bubble = document.createElement('div');
    bubble.className = `chatbot-message chatbot-message-${role}`;
    bubble.textContent = text;
    messages.appendChild(bubble);
    messages.scrollTop = messages.scrollHeight;
  };

  const renderSuggestions = (items) => {
    suggestions.innerHTML = '';
    (items || []).forEach((item) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chatbot-chip';
      button.textContent = item;
      button.addEventListener('click', () => {
        sendMessage(item);
      });
      suggestions.appendChild(button);
    });
  };

  let initialized = false;
  const ensureInit = () => {
    if (initialized) return;
    appendMessage(config.greeting, 'bot');
    renderSuggestions(config.suggestions);
    initialized = true;
  };

  const resetChat = () => {
    messages.innerHTML = '';
    suggestions.innerHTML = '';
    input.value = '';
    initialized = false;
  };

  const openPanel = () => {
    panel.hidden = false;
    launcher.setAttribute('aria-expanded', 'true');
    ensureInit();
    input.focus();
  };

  const closePanel = () => {
    panel.hidden = true;
    launcher.setAttribute('aria-expanded', 'false');
  };

  const sendMessage = async (text) => {
    const message = (text || input.value || '').trim();
    if (!message) return;

    ensureInit();
    appendMessage(message, 'user');
    input.value = '';
    input.disabled = true;

    const loading = document.createElement('div');
    loading.className = 'chatbot-message chatbot-message-bot chatbot-loading';
    loading.textContent = 'Thinking...';
    messages.appendChild(loading);
    messages.scrollTop = messages.scrollHeight;

    try {
      const res = await fetch('/api/chatbot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      });
      const data = await res.json();
      loading.remove();
      appendMessage(data.reply || 'I could not find that just now. Please try again.', 'bot');
      renderSuggestions(data.suggestions || config.suggestions);
    } catch (err) {
      loading.remove();
      appendMessage('Network issue. Please try again, or use the contact form and the team will follow up.', 'bot');
      renderSuggestions(['Contact', 'Memberships', 'Hours']);
    } finally {
      input.disabled = false;
      input.focus();
    }
  };

  launcher.addEventListener('click', () => {
    if (panel.hidden) {
      openPanel();
    } else {
      closePanel();
    }
  });

  minimizeButton.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    closePanel();
  });
  closeButton.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    closePanel();
    resetChat();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    sendMessage();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) {
      closePanel();
    }
  });
})();
