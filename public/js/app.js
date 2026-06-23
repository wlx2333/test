/**
 * 健康助手 — 前端交互逻辑
 */

(function () {
  'use strict';

  // ─── DOM 引用 ─────────────────────────────────
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const messagesContainer = $('#messagesContainer');
  const welcomeScreen = $('#welcomeScreen');
  const messageInput = $('#messageInput');
  const btnSend = $('#btnSend');
  const sidebar = $('#sidebar');
  const sidebarToggle = $('#sidebarToggle');
  const mobileMenuBtn = $('#mobileMenuBtn');
  const historyList = $('#historyList');
  const btnNewChat = $('#btnNewChat');
  const providerBadge = $('#providerBadge');
  const chatTitle = $('#chatTitle');
  const quickActions = $('#quickActions');
  const historySection = $('#historySection');
  const currentUserEl = $('#currentUser');
  const btnLogout = $('#btnLogout');

  // 登录相关 DOM
  const authOverlay = $('#authOverlay');
  const authTabs = $('#authTabs');
  const authError = $('#authError');
  const loginForm = $('#loginForm');
  const registerForm = $('#registerForm');
  const loginSubmit = $('#loginSubmit');
  const registerSubmit = $('#registerSubmit');

  // ─── 状态 ────────────────────────────────────
  let token = getToken();
  let conversationId = null;
  let isWaiting = false;
  let sessions = loadSessions(); // { id, title, conversationId }
  let activeSessionId = null;
  let currentUsername = '';

  // ─── Token 管理 ──────────────────────────────
  function getToken() {
    return localStorage.getItem('auth_token') || '';
  }

  function setToken(t) {
    token = t;
    if (t) {
      localStorage.setItem('auth_token', t);
    } else {
      localStorage.removeItem('auth_token');
    }
  }

  // 带 token 的 fetch 封装
  function authFetch(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return fetch(url, { ...opts, headers });
  }

  // ─── 初始化 ──────────────────────────────────
  async function init() {
    // 检查登录态
    if (token) {
      const valid = await verifyToken();
      if (valid) {
        showChat();
      } else {
        setToken('');
        showAuth();
      }
    } else {
      showAuth();
    }

    loadProviderInfo();
    renderHistory();
    bindEvents();
    autoResizeTextarea();
  }

  async function verifyToken() {
    try {
      const res = await authFetch('/api/auth/me');
      const data = await res.json();
      if (data.success) {
        currentUsername = data.username;
        if (currentUserEl) currentUserEl.textContent = currentUsername;
        return true;
      }
    } catch (_) {}
    return false;
  }

  function showAuth() {
    if (authOverlay) authOverlay.style.display = '';
    if (currentUserEl) currentUserEl.style.display = 'none';
    if (btnLogout) btnLogout.style.display = 'none';
  }

  function showChat() {
    if (authOverlay) authOverlay.style.display = 'none';
    if (currentUserEl) {
      currentUserEl.textContent = currentUsername;
      currentUserEl.style.display = '';
    }
    if (btnLogout) btnLogout.style.display = '';
  }

  // ─── 登录/注册事件 ────────────────────────────
  function bindAuthEvents() {
    // Tab 切换
    if (authTabs) {
      authTabs.addEventListener('click', (e) => {
        const btn = e.target.closest('.auth-tab');
        if (!btn) return;
        const tab = btn.dataset.tab;
        authTabs.querySelectorAll('.auth-tab').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        if (tab === 'login') {
          loginForm.style.display = '';
          registerForm.style.display = 'none';
        } else {
          loginForm.style.display = 'none';
          registerForm.style.display = '';
        }
        hideAuthError();
      });
    }

    // 登录
    if (loginForm) {
      loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(loginForm);
        const username = fd.get('username').trim();
        const password = fd.get('password').trim();
        await doAuth('/api/auth/login', { username, password });
      });
    }

    // 注册
    if (registerForm) {
      registerForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(registerForm);
        const username = fd.get('username').trim();
        const password = fd.get('password').trim();
        if (password.length < 4) {
          showAuthError('密码至少 4 位');
          return;
        }
        await doAuth('/api/auth/register', { username, password });
      });
    }

    // 退出
    if (btnLogout) {
      btnLogout.addEventListener('click', () => {
        setToken('');
        currentUsername = '';
        conversationId = null;
        activeSessionId = null;
        sessions = [];
        saveSessions();
        const messages = messagesContainer.querySelectorAll('.message');
        messages.forEach(m => m.remove());
        chatTitle.textContent = '健康助手';
        renderHistory();
        showAuth();
      });
    }
  }

  async function doAuth(url, body) {
    if (!body.username || !body.password) {
      showAuthError('用户名和密码不能为空');
      return;
    }
    setSubmitDisabled(true);
    hideAuthError();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (data.success) {
        setToken(data.token);
        currentUsername = data.username;
        if (currentUserEl) currentUserEl.textContent = currentUsername;
        showChat();
      } else {
        showAuthError(data.error || '操作失败');
      }
    } catch (_) {
      showAuthError('网络错误，请确认后端服务已启动');
    } finally {
      setSubmitDisabled(false);
    }
  }

  function setSubmitDisabled(disabled) {
    if (loginSubmit) loginSubmit.disabled = disabled;
    if (registerSubmit) registerSubmit.disabled = disabled;
  }

  function showAuthError(msg) {
    if (authError) {
      authError.textContent = msg;
      authError.style.display = '';
    }
  }

  function hideAuthError() {
    if (authError) {
      authError.style.display = 'none';
    }
  }

  // 获取后端配置信息
  async function loadProviderInfo() {
    try {
      const res = await fetch('/api/health');
      const data = await res.json();
      providerBadge.textContent = data.provider === 'dify' ? 'Dify' : 'Coze';
    } catch (_) {
      providerBadge.textContent = '离线';
      providerBadge.style.background = '#fef2f2';
      providerBadge.style.color = '#ef4444';
    }
  }

  // ─── 事件绑定 ────────────────────────────────
  function bindEvents() {
    bindAuthEvents();

    // 发送消息
    btnSend.addEventListener('click', () => sendMessage());
    messageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });

    // 输入框自动调整高度
    messageInput.addEventListener('input', autoResizeTextarea);

    // 侧边栏切换
    sidebarToggle.addEventListener('click', () => {
      sidebar.classList.add('collapsed');
    });
    mobileMenuBtn.addEventListener('click', () => {
      sidebar.classList.remove('collapsed');
    });

    // 文档点击关闭移动端侧边栏
    document.addEventListener('click', (e) => {
      if (window.innerWidth <= 768 &&
          !sidebar.contains(e.target) &&
          e.target !== mobileMenuBtn &&
          !mobileMenuBtn.contains(e.target)) {
        sidebar.classList.add('collapsed');
      }
    });

    // 快捷提问
    quickActions.addEventListener('click', (e) => {
      const chip = e.target.closest('.quick-chip');
      if (chip) {
        sendMessage(chip.dataset.msg);
      }
    });

    // 建议问题
    messagesContainer.addEventListener('click', (e) => {
      const chip = e.target.closest('.suggestion-chip');
      if (chip) {
        sendMessage(chip.dataset.msg);
      }
    });

    // 历史对话点击
    historyList.addEventListener('click', (e) => {
      const li = e.target.closest('li');
      if (li && li.dataset.sessionId) {
        switchSession(li.dataset.sessionId);
      }
    });

    // 新建对话
    btnNewChat.addEventListener('click', newChat);

    // 窗口大小变化时收起侧边栏
    window.addEventListener('resize', () => {
      if (window.innerWidth <= 768) {
        sidebar.classList.add('collapsed');
      } else {
        sidebar.classList.remove('collapsed');
      }
    });

    // 初始移动端状态
    if (window.innerWidth <= 768) {
      sidebar.classList.add('collapsed');
    }
  }

  // ─── 发送消息 ────────────────────────────────
  async function sendMessage(msg) {
    if (!token) {
      showAuth();
      return;
    }

    const text = (typeof msg === 'string' ? msg : messageInput.value.trim());
    if (!text || isWaiting) return;

    // 清除输入
    messageInput.value = '';
    autoResizeTextarea();
    messageInput.focus();

    // 隐藏欢迎界面
    hideWelcome();

    // 如果没有活跃会话，创建新会话
    if (!activeSessionId) {
      createNewSession();
    }

    // 渲染用户消息
    const shouldScroll = isNearBottom();
    renderMessage('user', text);
    if (shouldScroll || true) scrollToBottom();

    // 渲染 AI 加载状态
    const loadingEl = renderLoading();
    scrollToBottom();

    isWaiting = true;
    btnSend.disabled = true;

    try {
      const res = await authFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          conversationId: conversationId,
        }),
      });

      if (res.status === 401) {
        if (loadingEl) loadingEl.remove();
        setToken('');
        showAuth();
        renderMessage('assistant', '登录已过期，请重新登录。');
        return;
      }

      const data = await res.json();

      // 移除加载指示器
      if (loadingEl) loadingEl.remove();

      if (data.success) {
        conversationId = data.conversationId;
        renderMessage('assistant', data.reply);

        // 更新会话信息
        const session = sessions.find(s => s.id === activeSessionId);
        if (session) {
          session.conversationId = conversationId;
          if (session.title === '新对话') {
            session.title = text.slice(0, 20) + (text.length > 20 ? '…' : '');
          }
          saveSessions();
          renderHistory();
        }

        chatTitle.textContent = session?.title || '健康助手';
      } else {
        renderMessage('assistant', `❌ 出错了：${data.error || '未知错误'}`);
      }
    } catch (err) {
      if (loadingEl) loadingEl.remove();
      renderMessage('assistant', `❌ 网络错误：无法连接到后端服务，请确认服务已启动。\n\n> 启动命令：\`cd server && python server/main.py\``);
    } finally {
      isWaiting = false;
      btnSend.disabled = false;
      messageInput.focus();
      scrollToBottom();
    }
  }

  // ─── 消息渲染 ────────────────────────────────
  function renderMessage(role, content) {
    const div = document.createElement('div');
    div.className = `message ${role}`;

    const avatar = role === 'user' ? '👤' : '🍳';

    div.innerHTML = `
      <div class="message-avatar">${avatar}</div>
      <div class="message-body">
        <div class="message-role">${role === 'user' ? '你' : '健康助手'}</div>
        <div class="message-content">${formatContent(content)}</div>
      </div>
    `;

    messagesContainer.appendChild(div);

    // 如果消息中有表格/食材标签，做样式增强
    enhanceMessageContent(div);

    return div;
  }

  function renderLoading() {
    const div = document.createElement('div');
    div.className = 'message assistant';
    div.innerHTML = `
      <div class="message-avatar">🍳</div>
      <div class="message-body">
        <div class="message-role">健康助手</div>
        <div class="typing-indicator">
          <span class="typing-dot"></span>
          <span class="typing-dot"></span>
          <span class="typing-dot"></span>
        </div>
      </div>
    `;
    messagesContainer.appendChild(div);
    return div;
  }

  /**
   * 格式化 AI 回复内容：
   * - 将 Markdown 风格的标记转为 HTML
   * - 识别食材名加标签
   * - 识别步骤编号
   */
  function formatContent(text) {
    if (!text) return '';

    let html = escapeHtml(text);

    // 代码块处理
    html = html.replace(/```(\w*)\n?([\s\S]*?)```/g, '<pre><code>$2</code></pre>');
    html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

    // 标题
    html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
    html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
    html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');

    // 粗体 / 斜体
    html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');

    // 无序列表
    html = html.replace(/^[\-\*] (.+)$/gm, '<li>$1</li>');
    html = html.replace(/(<li>.*<\/li>)/s, '<ul>$1</ul>');

    // 有序列表（数字. 开头）
    html = html.replace(/^\d+\.\s+(.+)$/gm, '<li>$1</li>');

    // 分隔线
    html = html.replace(/^---$/gm, '<hr>');

    // 换行
    html = html.replace(/\n\n/g, '</p><p>');
    html = html.replace(/\n/g, '<br>');
    html = '<p>' + html + '</p>';

    // 清理空段落
    html = html.replace(/<p><\/p>/g, '');
    html = html.replace(/<p>(\s*<br>\s*)*<\/p>/g, '');

    return html;
  }

  /**
   * 增强消息内容：识别食材词汇添加高亮、识别步骤添加序号样式
   */
  function enhanceMessageContent(el) {
    // 给表格添加基本样式（AI 可能返回 Markdown 表格）
    // 不做过多 DOM 操作，保持简洁
  }

  function escapeHtml(str) {
    const map = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
    };
    return str.replace(/[&<>"]/g, (c) => map[c]);
  }

  // ─── 会话管理 ────────────────────────────────
  function loadSessions() {
    try {
      return JSON.parse(localStorage.getItem('recipe_sessions') || '[]');
    } catch (_) {
      return [];
    }
  }

  function saveSessions() {
    localStorage.setItem('recipe_sessions', JSON.stringify(sessions));
  }

  function createNewSession() {
    const id = 's_' + Date.now();
    const session = {
      id,
      title: '新对话',
      conversationId: null,
      createdAt: new Date().toISOString(),
    };
    sessions.unshift(session);
    activeSessionId = id;
    conversationId = null;
    saveSessions();
    renderHistory();
    chatTitle.textContent = '健康助手';
  }

  function newChat() {
    // 清空消息
    const messages = messagesContainer.querySelectorAll('.message');
    messages.forEach(m => m.remove());
    activeSessionId = null;
    conversationId = null;
    chatTitle.textContent = '健康助手';
    renderHistory();
    messageInput.focus();
  }

  function switchSession(sessionId) {
    const session = sessions.find(s => s.id === sessionId);
    if (!session) return;

    activeSessionId = sessionId;
    conversationId = session.conversationId;
    chatTitle.textContent = session.title;

    // 清空消息
    const messages = messagesContainer.querySelectorAll('.message');
    messages.forEach(m => m.remove());
    hideWelcome();

    // 提示切换
    const div = document.createElement('div');
    div.className = 'message assistant';
    div.innerHTML = `
      <div class="message-avatar">🔄</div>
      <div class="message-body">
        <div class="message-role">系统提示</div>
        <div class="message-content">已切换到「${escapeHtml(session.title)}」，继续对话即可</div>
      </div>
    `;
    messagesContainer.appendChild(div);
    scrollToBottom();
    renderHistory();
  }

  function renderHistory() {
    historyList.innerHTML = '';

    if (sessions.length === 0) {
      historyList.innerHTML = '<li class="history-empty">暂无对话记录</li>';
      return;
    }

    sessions.forEach(s => {
      const li = document.createElement('li');
      li.dataset.sessionId = s.id;
      li.innerHTML = `💬 ${escapeHtml(s.title)}`;
      if (s.id === activeSessionId) {
        li.classList.add('active');
      }
      historyList.appendChild(li);
    });
  }

  function hideWelcome() {
    if (welcomeScreen.style.display !== 'none') {
      welcomeScreen.style.display = 'none';
    }
  }

  // ─── 工具函数 ────────────────────────────────
  function scrollToBottom() {
    requestAnimationFrame(() => {
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
    });
  }

  function isNearBottom() {
    const threshold = 80;
    return messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight < threshold;
  }

  function autoResizeTextarea() {
    messageInput.style.height = 'auto';
    messageInput.style.height = Math.min(messageInput.scrollHeight, 120) + 'px';
  }

  // ─── 启动 ────────────────────────────────────
  init();

})();
