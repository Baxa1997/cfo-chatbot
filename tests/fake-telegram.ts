import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const TOKEN = `1000:${"a".repeat(35)}`;

/** Imitates the parts of the Bot API that the server uses. */
export async function fakeTelegram(port = 0) {
  const sent: { chat_id: number; text: string }[] = [];
  const state = { webhook: "", revoked: false, blockedBy: 0 };
  let updates: { update_id: number }[] = [];
  let nextId = 1;
  let waiting: { offset: number; reply: () => void } | undefined;

  const server = createServer(async (request, response: ServerResponse) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
    const [, bot, method] = (request.url ?? "").split("/");
    const reply = (status: number, json: object) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(json));
    };
    const ok = (result: unknown) => reply(200, { ok: true, result });
    if (bot !== `bot${TOKEN}` || state.revoked) return reply(401, { ok: false });
    if (method === "getMe") return ok({ id: 1000, is_bot: true, username: "cfo_test_bot" });
    if (method === "getWebhookInfo") return ok({ url: state.webhook });
    if (method === "sendMessage") {
      if (body.chat_id === state.blockedBy) return reply(403, { ok: false });
      sent.push(body);
      return ok({ message_id: 1 });
    }
    if (method === "getUpdates") {
      updates = updates.filter((u) => u.update_id >= body.offset);
      if (updates.length) return ok(updates);
      const timer = setTimeout(() => ok([]), 1000);
      waiting = { offset: body.offset, reply: () => { clearTimeout(timer); ok(updates); } };
      return;
    }
    ok(true);
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    sent,
    state,
    write(id: number, text: string | undefined, extra: { type?: string; language_code?: string; first_name?: string; username?: string } = {}) {
      const { type = "private", language_code = "en", first_name = `User ${id}`, username } = extra;
      updates.push({
        update_id: nextId++,
        message: { message_id: 1, text, chat: { id, type }, from: { id, first_name, username, language_code } },
      } as { update_id: number });
      waiting?.reply();
      waiting = undefined;
    },
    close: () => { server.closeAllConnections(); server.close(); },
  };
}
