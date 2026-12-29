// Cron da Cloudflare (grátis): chama o /healthz dos workers na Render a cada 10 min
// para o serviço grátis não hibernar (ele dorme após 15 min sem acesso).
export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      fetch(env.KEEPALIVE_URL, { headers: { "user-agent": "radar-keepalive" } })
        .then((r) => console.log("keepalive", r.status))
        .catch((err) => console.error("keepalive falhou", String(err))),
    );
  },
  async fetch() {
    return new Response("radar-keepalive", { status: 200 });
  },
};
