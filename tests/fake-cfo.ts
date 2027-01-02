import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const article = (id: number, title: string, text: string, extra: object = {}) => ({
  id, parent: 2, published: true, children: [],
  title_en: title, summary_en: `About: ${title}`, content_en: `<h1>${title}</h1><p>${text}</p>`,
  title_ru: `${title} RU`, summary_ru: "", content_ru: `<p>${text} по-русски</p>`,
  // Not translated yet.
  title_uz: "", summary_uz: null, content_uz: "",
  ...extra,
});

/** Imitates the two requests that the server makes to CFO.uz. All names and texts are made up. */
export async function fakeCfo() {
  const state = {
    knowledge: 200,
    profile: 200,
    asked: [] as string[],
    articles: [
      article(6, "Creating an invoice", "Open EDO, then Drafts, and press Create. Choose the buyer by its TIN."),
      article(7, "Uploading a bank statement", "Open Bank and cash, then the statement journal, and press Upload."),
      article(17, "Unfinished draft", "A secret plan about zebras.", { published: false }),
    ],
  };
  const server = createServer((request, response) => {
    const reply = (status: number, json: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(json));
    };
    const { pathname } = new URL(request.url!, "http://localhost");
    if (pathname === "/knowledge/nodes/tree/") {
      const section = { id: 2, published: true, title_en: "Getting started", title_ru: "Начало работы", title_uz: "Boshlash" };
      return reply(state.knowledge, { count: 1, results: [{ ...section, children: state.articles }] });
    }
    if (pathname === "/users/profile") {
      const { authorization = "" } = request.headers;
      state.asked.push(authorization);
      if (!authorization.startsWith("Bearer good")) return reply(401, { detail: "no" });
      return reply(state.profile, { id: 5, tin: "123456789", name: "Example LLC" });
    }
    reply(404, {});
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { state, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
