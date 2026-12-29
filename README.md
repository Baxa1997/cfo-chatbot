# CFO chatbot

An AI chat that any CFO project can include with one script tag, and a dashboard to manage it.
The interface and the chat work in Uzbek, Russian and English.

| Part | Folder | What it does |
|---|---|---|
| Server | `server/` | Chat API, Telegram bots, search over the knowledge base, SQLite storage |
| Dashboard | `web/` | React app: conversations, requests, knowledge base, settings |
| Widget | `widget/` | The chat itself, built into a single `widget.js` |

## Run it

Needs Node.js 22.18 or newer.

```sh
npm install
cp .env.example .env   # set ADMIN_PASSWORD
npm run build
npm start              # http://localhost:3000
```

The first start creates a sample project with made-up data. Open `/demo.html` to see the chat on a page.

For development, `npm run dev` starts the dashboard on http://localhost:5173 and reloads on changes.
`npm test` runs the tests.

## Connect Claude

```sh
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

After `ant auth login`, also set `ANTHROPIC_PROFILE` in `.env` to the name of the profile (normally `default`).
On a server, use `ANTHROPIC_API_KEY`.

Without credentials the chat runs in demo mode: it returns the best matching passage word for word.

## Add the chat to a project

Create an assistant for the project in the dashboard, then copy the script from **Channels**:

```html
<script src="https://YOUR-SERVER/widget.js" data-key="pk_..." async></script>
```

Optional attributes are `data-lang="uz|ru|en"` and `data-position="left"`. The page can also control the chat:

```js
CfoChatbot.setContext({ page: "Budget", currency: "UZS", rows }); // figures to answer from, up to 20,000 characters
CfoChatbot.setLanguage("ru");
CfoChatbot.open();
CfoChatbot.close();
```

`CfoChatbot` exists once `widget.js` has loaded, for example in the page's `load` event.

## Telegram

1. In Telegram, open @BotFather, send `/newbot` and copy the token.
2. In the dashboard, open **Channels → Telegram** and paste it.
3. Send the bot `/start`, then approve yourself in the same place.

New people get no answers until you approve them. You can open the bot to everyone, but then anyone who
finds it can ask about everything in the knowledge base. It answers in private chats only, not in groups.
`/new` starts a new conversation.

Conversations appear in the dashboard next to those from the website, and an operator's reply goes back
to Telegram. Tick "Notify when an operator is needed" for the people who should hear about waiting users.

The server asks Telegram for new messages, so it needs no public address, only access to
`api.telegram.org`. Run one copy of the server: two copies would compete for the same bot.

## How an answer is made

1. If the question is the same as an "exact answer" entry, that reply is returned as is.
2. Otherwise a keyword search (BM25) picks the best passages from the published knowledge.
3. Claude answers from those passages and the page's own figures. It can search again with other
   words, including in another language.
4. If the answer isn't there, the chat says so and marks the conversation for an operator.
   The question also appears on the home page, where you can add an answer.

## Before real financial data goes in

- **The key in the script is public.** Anyone who can open the chat can ask about everything in that
  assistant's knowledge base. Put confidential data only in projects that require a login, and use a
  separate assistant for each audience.
- "Allowed websites" stops other sites from using the chat. It doesn't replace a login, because a
  program outside a browser can send any origin.
- Questions, the matching passages and the page's figures are sent to the Claude API. The default
  model, Claude Opus 5.6, needs 30-day data retention at Anthropic.
- Serve it over HTTPS and set `PUBLIC_URL` to that address, so the login cookie is marked secure.
- Back up `DATA_DIR`. It holds everything, including Telegram bot tokens, unencrypted.
