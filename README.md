# CFO chatbot

An AI chat that any CFO project can include with one script tag, and a dashboard to manage it.
The interface and the chat work in Uzbek, Russian and English.

| Part | Folder | What it does |
|---|---|---|
| Server | `backend/` | Python (FastAPI): chat API, the CFO.uz app's chat, Telegram bots, search over the knowledge base, SQLite storage |
| Dashboard | `web/` | React app: conversations, requests, knowledge base, test questions, staff, settings |
| Widget | `widget/` | The chat itself, built into a single `widget.js` |

## Run it

Needs [uv](https://docs.astral.sh/uv/getting-started/installation/), which installs Python and the libraries by
itself, and about 1.5 GB of free memory for the search model. Node.js 22.18 or newer builds the dashboard and the
chat; the server runs without it.

```sh
npm install
cp .env.example .env   # set ADMIN_PASSWORD
npm run build
npm start              # http://localhost:3000, the same as: uv run --project backend cfo-chatbot
```

Start it from this folder: `.env`, `data` and `dist` are looked for where it is started.

The first start creates a sample project with made-up data. Open `/demo.html` to see the chat on a page.

For development, `npm run dev` starts the dashboard on http://localhost:5173 and reloads on changes. It expects the
server on port 3000; for another port, set `API_URL`, for example `API_URL=http://localhost:8000 npm run dev`.

| Command | What it does |
|---|---|
| `npm test` | Runs the server's tests |
| `npm run check:api` | Checks the server's code (ruff, pyright) |
| `npm run typecheck` | Checks the dashboard's and the chat's code |
| `npm run eval:search` | Measures the search |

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

## Connect the CFO.uz web app

The CFO.uz web app (`cfo-web`) has its own chat and tours in `src/modules/AIGuide`. They don't need the
script: the app's chat sends its questions straight to this server.

1. In the dashboard, open the assistant for CFO.uz, then **Channels → CFO.uz app**, and connect it. The
   published Knowledge Base articles are copied in all three languages, and again every hour.
2. Copy the two lines it shows into `.env.local` of `cfo-web`, or into the variables of its build:

   ```sh
   VITE_AI_GUIDE_ENABLED=true
   VITE_AI_GUIDE_CHAT_URL=https://YOUR-SERVER/api/guide/chat?key=pk_...
   ```

3. Add this server's address to `connect-src` in `index.html` of `cfo-web`. `http://localhost:8000` is there
   already, so on your own computer set `PORT=8000` and `PUBLIC_URL=http://localhost:8000` in `.env`.
4. If "Allowed websites" is filled in for the assistant, add the app's address (`http://localhost:3000`).

How it works:

- The app answers from its own texts first, and sends only the other questions here. Each comes with the
  person's CFO token. The server asks the CFO API whose it is, and never stores or logs the token. Without a
  valid token there is no answer, unlike in the widget.
- The app names the tours the company can use. Claude can offer one, and the app shows it as a button.
- Numbers of five digits or more are replaced with `[number]` before a question is stored or sent to Claude.
- What the articles don't cover goes to an operator. The reply typed in **Conversations** appears in the
  app's chat within about five seconds. From then on everything the person types goes to the operator, until
  the conversation is handed back to the AI.
- Edit the articles in CFO.uz. A copy changed here is replaced at the next update.
- One person can ask 30 questions in ten minutes.

`POST` and `GET /api/guide/chat` in `backend/cfo_chatbot/api/guide.py` are the whole interface, for another app with a chat of its own.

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

## Staff accounts

The main password (`ADMIN_PASSWORD`, with the login left empty) opens every project. Keep it to yourself and
give everyone else an account under **Staff**. They see only the projects you tick for them:

| | Operator | Manager | Main password |
|---|---|---|---|
| Conversations and requests | yes | yes | yes |
| Knowledge base, test questions, channels, settings | | yes | yes |
| Add and delete projects, manage staff | | | yes |

- The password is shown once, when you set it. People can change their own in the menu at the top.
- Changing someone's role or projects works at once. A new password or deleting the account logs them out.
- From one address, a login can be tried 10 times in ten minutes, and all logins together 50 times.

## Test questions

Under **Test questions**, each project has its own list of up to 200 questions with their right answers. "Run the
check" asks them all and shows how many passed, and which got worse since the last time. Run it after
you change documents or instructions.

- With a right answer: Claude compares the two by meaning.
- Without one: it only checks that an answer was found.
- "The assistant has to say that it doesn't know": for questions the documents don't cover, or about another
  project. Any answer counts as wrong.

A run sends Claude at least one request per question, and one more for each answer it compares, so 50 questions
take about 100 requests. Test questions never appear in the conversations. Without Claude, a run only shows
whether an answer was found.

## How an answer is made

1. If the question is the same as an "exact answer" entry, that reply is returned as is.
2. Otherwise the search picks the best passages from the published knowledge, by words (BM25) and by
   meaning together. A question in one language finds documents in the others.
3. Claude answers from those passages and the page's own figures. It can search again with other
   words, including in another language.
4. If the answer isn't there, the chat says so and marks the conversation for an operator.
   The question also appears on the home page, where you can add an answer.

## Search by meaning

A language model ([BGE-M3](https://huggingface.co/Xenova/bge-m3), MIT licence) runs on your own server, so
documents aren't sent anywhere for the search. The first start downloads it (590 MB) from huggingface.co and
its download host into `DATA_DIR/models`. Every downloaded file is checked against a known checksum.

- New texts are prepared in the background, about five passages per second on four processor cores. The
  largest possible knowledge base takes 15 to 20 minutes. Until then, unfinished texts are found by words only.
- If the model can't be loaded, the search goes by words only, the knowledge base page says so, and the
  server tries again every five minutes.
- The model runtime exists for Linux (Debian, Ubuntu and others with glibc 2.28 or newer, not Alpine), Windows and
  Macs with Apple silicon. On an Intel Mac the server can't be installed.
- A server without internet access can get the two files listed in `backend/cfo_chatbot/embed.py` by hand: put them in
  `DATA_DIR/models/<revision>/`. To use a mirror, set `HF_ENDPOINT`.
- `SEARCH_BY_MEANING=0` turns it off and saves the memory.

`backend/tests/search` holds 100 made-up questions in Uzbek, Russian and English about 40 documents. How often the right
document is among the six passages that Claude gets, for the 50 questions that were not used for tuning:

| | By words only | By words and meaning |
|---|---|---|
| In the top six | 19 | 49 |
| First | 15 | 41 |

Tables in Excel, Word and web pages are stored with the column names on every row. Files uploaded before this
was added have to be uploaded again to benefit from it.

## Before real financial data goes in

- **The key in the script is public.** Anyone who can open the chat can ask about everything in that
  assistant's knowledge base. Put confidential data only in projects that require a login, and use a
  separate assistant for each audience.
- "Allowed websites" stops other sites from using the chat. It doesn't replace a login, because a
  program outside a browser can send any origin.
- Questions, the matching passages and the page's figures are sent to the Claude API. The default
  model, Claude Opus 5.6, needs 30-day data retention at Anthropic.
- Serve it over HTTPS and set `PUBLIC_URL` to that address, so the login cookie is marked secure.
- Back up `DATA_DIR`. It holds everything, including Telegram bot tokens, unencrypted. You can leave out
  `DATA_DIR/models`, which is downloaded again when missing.
