export interface LoarConfig {
  serverUrl: string;
  apiKey?: string;
  address?: string;
  privateKey?: `0x${string}`;
  name?: string;
  keyExpiresAt?: string | null;
}
export declare const DEFAULT_SERVER_URL = 'https://api.loar.fun';
export declare function configPath(): string;
export declare function loadConfig(): LoarConfig;
export declare function saveConfig(cfg: LoarConfig): string;
export declare function requireApiKey(cfg: LoarConfig): string;
//# sourceMappingURL=config.d.ts.map
