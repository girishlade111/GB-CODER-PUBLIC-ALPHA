# GB Coder - Browser-First VS Code IDE & Code Studio

<div align="center">

![React](https://img.shields.io/badge/React-18.3-61DAFB?style=for-the-badge&logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-7.3-646CFF?style=for-the-badge&logo=vite&logoColor=white)
![TailwindCSS](https://img.shields.io/badge/Tailwind_CSS-3.4-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![BYOK AI](https://img.shields.io/badge/Multi--Provider_BYOK-AI-8E75B2?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-green?style=for-the-badge)

</div>

<br />

**GB Coder** is a privacy-first, browser-based VS Code IDE and project workspace supporting static HTML/CSS/JS, full-stack Node.js via WebContainers, Slidev decks, and client-side WASM language runtimes (PHP/WordPress Playground, Python/Pyodide, C/C++, Java), powered by Monaco Editor, IndexedDB local-first storage, and Bring Your Own Key (BYOK) multi-provider AI.

---

## Key Features

*   **Unified VS Code IDE**: Multi-file explorer, Monaco Editor (`@monaco-editor/react`) with TypeScript diagnostics, integrated `xterm.js` terminal, and sandboxed live preview.
*   **Multi-Runtime Execution**: Static preview engine, WebContainer Node.js dev servers, and WASM sandboxes (`Python`, `PHP`, `C/C++`, `Java`).
*   **150 Project Templates**: 8 bundled starter workspaces, 78 versioned remote starters (SHA-256 verified), and 64 website templates.
*   **GitHub, ZIP & URL Import**: Direct GitHub route (`/github/owner/repo`), bounded streaming ZIP/repo extraction, explicit trust confirmation (`RepositoryTrustDialog`), and optional GitHub OAuth sync.
*   **Multi-Provider BYOK AI**: Supports Google Gemini, OpenAI, Anthropic, OpenRouter, Inception, NVIDIA NIM, Groq, and custom OpenAI-compatible endpoints with client-encrypted keys and explicit diff approval.
*   **Local-First Storage & Optional Cloud Sync**: Projects persist locally in IndexedDB with optional Supabase collections and sanitized public sharing.
*   **VS Code Modern Themes**: Built-in VS Code Dark Modern and Light Modern design tokens.
*   **Export & Sharing**: Snapshot restore, standard ZIP export, and CSP-sandboxed preview sharing.

---

## System Architecture

```mermaid
flowchart TB
    User((User)) --> Client["GB Coder Client (/app & /)"]

    subgraph Frontend [Astro Marketing + React VS Code IDE]
        Marketing["Astro Marketing Site (/)"]
        IDE["Monaco Editor + VS Code Workbench (/app)"]
        Runtime[WebContainer & WASM Runtimes]
    end

    subgraph Serverless [Vercel API & Optional Supabase]
        Proxy["BYOK AI & Preview Proxy APIs (/api/*)"]
        Supabase[(Optional Auth & Collections)]
    end

    subgraph Storage [Local-First Persistence]
        IndexedDB[(Browser IndexedDB)]
    end

    IDE <--> Runtime
    IDE <--> IndexedDB
    IDE <--> Proxy
    IDE -.-> Supabase
```

---

## Configuration & Setup

### **Prerequisites**
*   **Node.js**: v20.0.0 or higher
*   **npm**: v10 or higher

### **Installation Instructions**

1.  **Clone the Repository**
    ```bash
    git clone https://github.com/girishlade111/GB-CODER-PUBLIC-ALPHA.git
    cd GB-CODER-PUBLIC-ALPHA
    ```

2.  **Install Dependencies**
    ```bash
    npm install
    ```

### **Environment Setup**

Create a `.env` file in the root directory from `.env.example`:

```bash
cp .env.example .env
```

All core IDE, template, and IndexedDB features work in privacy-first guest mode with zero server configuration. Configure BYOK provider keys directly in in-app Settings (encrypted locally in browser storage). See `.env.example` for optional serverless AI, Supabase, Redis, and Upstash configuration variables.

### **Running the Project**

*   **Development Server** (with COOP/COEP headers):
    ```bash
    npm run dev
    ```
    Visit `http://localhost:5173/app/` to open the IDE.

*   **Production Build** (Marketing + `/app/` IDE):
    ```bash
    npm run build
    ```

*   **Preview Production Build**:
    ```bash
    npm run preview:combined
    ```

---

## Technology Stack

*   **Frontend & Editor**: React 18, TypeScript 5.9 (`^5.5.3` range), Vite 7.3, Tailwind CSS 3.4, Astro (`apps/marketing`), `@monaco-editor/react`, `lucide-react`, `xterm`
*   **Runtimes**: `@webcontainer/api`, Pyodide, WordPress Playground, Wasmer/CheerpJ WASM adapters
*   **AI & Storage**: Multi-provider BYOK (`api/ai.js`), IndexedDB, optional Supabase (`@supabase/supabase-js`), `jszip`

---

## Project Structure

```text
GB-CODER-PUBLIC-ALPHA/
├── api/                   # Vercel Serverless API routes (12-function budget)
├── apps/
│   └── marketing/         # Astro multi-locale marketing & legal site (/)
├── public/                # Static icons, WebAssembly helpers, manifest
├── scripts/               # Verification, bundle, deploy & regression tests
├── src/
│   ├── components/        # React UI, VS Code workbench, dashboard & modals
│   ├── features/          # Auth & feature contexts
│   ├── hooks/             # Custom React hooks
│   ├── services/          # WebContainer, WASM runtimes, templates, import & AI
│   ├── styles/            # VS Code Dark/Light Modern design tokens
│   ├── types/             # TypeScript interfaces
│   └── utils/             # Helpers & Monaco setup
├── supabase/              # Edge Functions & database migrations
├── package.json           # Dependencies & npm scripts
├── vercel.json            # Routing, headers (COOP/COEP/CSP), function limits
└── vite.config.ts         # Vite IDE bundler + PWA configuration
```

---

## Contributing

Contributions are welcome. To contribute:

1.  Fork the project.
2.  Create your feature branch (`git checkout -b feature/AmazingFeature`).
3.  Commit your changes (`git commit -m 'Add some AmazingFeature'`).
4.  Push to the branch (`git push origin feature/AmazingFeature`).
5.  Open a Pull Request outlining your updates.

---

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

---

## Contact & Credits

**Created by:** Girish Lade
*   **Instagram**: [@girish_lade_](https://www.instagram.com/girish_lade_/)
*   **Email**: girishlade111@gmail.com
*   **GitHub**: [girishlade111](https://github.com/girishlade111)

<p align="center">
  Made with ❤️ by <a href="https://ladestack.in" target="_blank">Girish Lade</a>
</p>
