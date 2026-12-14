# Third-party notices

KELVYRON's runtime (`runtime/`, `scripts/`, `installer/`, `hooks/`, `integrations/`, `company/`) has no third-party dependencies: it uses Node.js only.

The web UI (`frontend/`) bundles the components below into its build (`frontend/dist`). Each keeps its own license; the full texts, with their copyright notices, are in [`LICENSES/third-party/`](LICENSES/third-party/). All are compatible with the GNU AGPL, version 3 or later.

| Component | Version | License | Project | License text |
|---|---|---|---|---|
| React (`react`, `react-dom`, `scheduler`) | 19.3.1 / 0.28.0 | MIT | https://react.dev/ | `react.txt`, `react-dom.txt`, `scheduler.txt` |
| React Router (`react-router`, `react-router-dom`) | 7.18.7 | MIT | https://github.com/remix-run/react-router | `react-router.txt`, `react-router-dom.txt` |
| `cookie` (React Router dependency) | 1.1.1 | MIT | https://github.com/jshttp/cookie | `cookie.txt` |
| `set-cookie-parser` (React Router dependency) | 2.7.3 | MIT | https://github.com/nfriedly/set-cookie-parser | `set-cookie-parser.txt` |
| Lucide icons (`lucide-react`) | 1.90.0 | ISC | https://lucide.dev | `lucide-react.txt` |
| Tailwind CSS base styles (preflight and utilities generated into the CSS) | 4.3.5 | MIT | https://tailwindcss.com | `tailwindcss.txt` |
| Inter variable font (`@fontsource-variable/inter`) | 5.3.1 | SIL Open Font License 1.1 | https://fontsource.org/fonts/inter | `fontsource-variable-inter.txt` |
| JetBrains Mono variable font (`@fontsource-variable/jetbrains-mono`) | 5.3.1 | SIL Open Font License 1.1 | https://fontsource.org/fonts/jetbrains-mono | `fontsource-variable-jetbrains-mono.txt` |

Build and test tools (Vite, TypeScript, the Tailwind CSS compiler, Vitest, Testing Library and their dependencies, listed in `frontend/package.json` under `devDependencies`) are used to build and check the web UI; they are not part of the built output.

When you update a frontend dependency, update this table and its license text in `LICENSES/third-party/`.
