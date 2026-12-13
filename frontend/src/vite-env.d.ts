/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_BOOTSTRAP_MODE?: 'demo' | 'live';
  readonly VITE_BOOTSTRAP_API_BASE?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
