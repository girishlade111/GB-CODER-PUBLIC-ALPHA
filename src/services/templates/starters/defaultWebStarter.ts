export const DEFAULT_STARTER_HTML = `<!-- Welcome to GB Coder! -->
<!-- This is a modern, responsive starter template. -->
<div class="welcome-container">
  <div class="hero-card">
    <div class="hero-icon">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="16 18 22 12 16 6"></polyline>
        <polyline points="8 6 2 12 8 18"></polyline>
      </svg>
    </div>
    <h1 class="hero-title">Welcome to <span class="gradient-text">GB Coder</span></h1>
    <p class="hero-subtitle">The fastest way to prototype and build modern web applications directly in your browser.</p>
    
    <div class="feature-grid">
      <div class="feature-item">
        <span>Instant Preview</span>
      </div>
      <div class="feature-item">
        <span>AI Assisted</span>
      </div>
      <div class="feature-item">
        <span>React &amp; Vue</span>
      </div>
    </div>

    <div class="action-group">
      <button class="primary-button" id="startBtn">
        Start Building
      </button>
      <input type="text" class="styled-input" id="nameInput" placeholder="Enter your name..." />
    </div>
    
    <div id="greetingMsg" class="greeting-message hidden"></div>
  </div>
</div>`;

export const DEFAULT_STARTER_CSS = `/* Modern CSS Reset & Variables */
:root {
  --bg-dark: #09090b;
  --bg-card: #18181b;
  --border-color: #27272a;
  --text-main: #fafafa;
  --text-muted: #a1a1aa;
  --accent-primary: #8b5cf6;
  --accent-hover: #7c3aed;
  --gradient-start: #3b82f6;
  --gradient-end: #8b5cf6;
}

* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  font-family: 'Inter', system-ui, -apple-system, sans-serif;
  background-color: var(--bg-dark);
  color: var(--text-main);
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2rem;
  line-height: 1.5;
}

/* Container & Card Styling */
.welcome-container {
  width: 100%;
  max-width: 600px;
}

.hero-card {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 16px;
  padding: 3rem 2rem;
  text-align: center;
  box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5);
  animation: fadeUp 0.6s cubic-bezier(0.16, 1, 0.3, 1);
}

.hero-icon {
  display: inline-flex;
  padding: 1rem;
  background: rgba(139, 92, 246, 0.1);
  border-radius: 16px;
  color: var(--accent-primary);
  margin-bottom: 1.5rem;
}

.hero-title {
  font-size: 2.5rem;
  font-weight: 800;
  letter-spacing: -0.025em;
  margin-bottom: 1rem;
}

.gradient-text {
  background: linear-gradient(135deg, var(--gradient-start), var(--gradient-end));
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
}

.hero-subtitle {
  color: var(--text-muted);
  font-size: 1.125rem;
  margin-bottom: 2.5rem;
  max-width: 400px;
  margin-inline: auto;
}

/* Feature Grid */
.feature-grid {
  display: flex;
  justify-content: center;
  gap: 1.5rem;
  margin-bottom: 2.5rem;
  flex-wrap: wrap;
}

.feature-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.875rem;
  color: var(--text-muted);
  background: rgba(255, 255, 255, 0.05);
  padding: 0.5rem 1rem;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.05);
}

/* Interactive Elements */
.action-group {
  display: flex;
  gap: 1rem;
  justify-content: center;
  flex-wrap: wrap;
}

.primary-button {
  background: var(--accent-primary);
  color: white;
  border: none;
  padding: 0.75rem 1.5rem;
  border-radius: 8px;
  font-weight: 600;
  font-size: 1rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.primary-button:hover {
  background: var(--accent-hover);
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(139, 92, 246, 0.3);
}

.styled-input {
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid var(--border-color);
  color: var(--text-main);
  padding: 0.75rem 1rem;
  border-radius: 8px;
  font-size: 1rem;
  outline: none;
  transition: border-color 0.2s;
  width: 100%;
  max-width: 200px;
}

.styled-input:focus {
  border-color: var(--accent-primary);
}

.greeting-message {
  margin-top: 1.5rem;
  font-weight: 500;
  color: var(--accent-primary);
  animation: fadeIn 0.3s ease;
}

.hidden {
  display: none;
}

/* Animations */
@keyframes fadeUp {
  from { opacity: 0; transform: translateY(20px); }
  to { opacity: 1; transform: translateY(0); }
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}`;

export const DEFAULT_STARTER_JS = `// Interactive Logic
const startBtn = document.getElementById('startBtn');
const nameInput = document.getElementById('nameInput');
const greetingMsg = document.getElementById('greetingMsg');

startBtn?.addEventListener('click', () => {
  const name = nameInput.value.trim();
  
  startBtn.style.transform = 'scale(0.95)';
  setTimeout(() => {
    startBtn.style.transform = '';
  }, 100);
  
  if (name) {
    greetingMsg.textContent = \`Hello \${name}! Ready to build something amazing?\`;
    greetingMsg.classList.remove('hidden');
  } else {
    nameInput.focus();
    nameInput.style.borderColor = '#ef4444';
    setTimeout(() => {
      nameInput.style.borderColor = '';
    }, 1000);
  }
});`;
