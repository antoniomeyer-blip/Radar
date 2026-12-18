import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// Sem cache incremental (todas as páginas são dinâmicas, por usuário).
export default defineCloudflareConfig({});
