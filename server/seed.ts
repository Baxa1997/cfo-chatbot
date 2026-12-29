import { randomUUID } from "node:crypto";
import type { Db, Lang } from "./db.ts";

/** All company names, people and figures here are made up. */
const KNOWLEDGE: [kind: "text" | "qa", title: string, content: string, priority: number][] = [
  [
    "text",
    "Moliyaviy natijalar, 2026-yil III chorak",
    `Tushum: 4 820 mln so'm (II chorakda 4 310 mln so'm).
Tannarx: 2 750 mln so'm.
Yalpi foyda: 2 070 mln so'm.
Operatsion xarajatlar: 1 290 mln so'm.
Operatsion foyda: 780 mln so'm.
Sof foyda: 640 mln so'm.`,
    5,
  ],
  [
    "text",
    "Движение денежных средств, сентябрь 2026",
    `Остаток на начало месяца: 1 150 млн сум.
Поступления от клиентов: 1 680 млн сум.
Платежи поставщикам: 940 млн сум.
Зарплата и налоги: 410 млн сум.
Прочие платежи: 120 млн сум.
Остаток на конец месяца: 1 360 млн сум.`,
    4,
  ],
  [
    "text",
    "Budget 2026 by department",
    `Sales: 1,400 mln UZS, 71% used.
Marketing: 620 mln UZS, 84% used.
IT: 540 mln UZS, 63% used.
Administration: 780 mln UZS, 74% used.
A department that has used 90% of its budget needs CFO approval for any new expense.`,
    4,
  ],
  [
    "text",
    "To'lovlarni tasdiqlash tartibi",
    `10 mln so'mgacha bo'lgan to'lovni bo'lim rahbari tasdiqlaydi.
10 mln so'mdan 100 mln so'mgacha bo'lgan to'lovni moliya direktori tasdiqlaydi.
100 mln so'mdan yuqori to'lov uchun bosh direktor imzosi ham kerak.
Tasdiqlangan hisob-faktura 3 ish kuni ichida to'lanadi.`,
    3,
  ],
  [
    "qa",
    "Как закрыть месяц?",
    "Проверьте, что все первичные документы загружены, сверьте банк и кассу, затем нажмите «Закрыть период» в разделе «Отчёты». Срок закрытия: 5-й рабочий день следующего месяца.",
    3,
  ],
  [
    "qa",
    "Who can see the reports?",
    "The CFO, the chief accountant and the CEO see every report. Department heads see only their own budget.",
    2,
  ],
];

type Turn = [role: "user" | "assistant" | "operator", text: string, source?: string];

const CONVERSATIONS: { lang: Lang; turns: Turn[]; needsOperator?: boolean }[] = [
  {
    lang: "uz",
    turns: [
      ["user", "III chorakda sof foyda qancha bo'ldi?"],
      ["assistant", "2026-yil III chorakda sof foyda 640 mln so'm bo'ldi.", KNOWLEDGE[0][1]],
    ],
  },
  {
    lang: "ru",
    turns: [
      ["user", "Какой остаток денег на конец сентября?"],
      ["assistant", "На конец сентября 2026 года остаток составил 1 360 млн сум.", KNOWLEDGE[1][1]],
      ["user", "А какая дебиторская задолженность?"],
      ["assistant", "В базе знаний нет данных о дебиторской задолженности. Я передал вопрос оператору."],
    ],
    needsOperator: true,
  },
  {
    lang: "en",
    turns: [
      ["user", "Which department is closest to its budget limit?"],
      ["assistant", "Marketing: it has used 84% of its 620 mln UZS budget.", KNOWLEDGE[2][1]],
    ],
  },
  {
    lang: "uz",
    turns: [
      ["user", "45 mln so'mlik to'lovni kim tasdiqlaydi?"],
      ["assistant", "Bunday to'lovni moliya direktori tasdiqlaydi.", KNOWLEDGE[3][1]],
    ],
  },
  {
    lang: "ru",
    turns: [
      ["user", "Когда будет готов отчёт за октябрь?"],
      ["assistant", "В базе знаний нет срока готовности этого отчёта. Я передал вопрос оператору."],
      ["operator", "Здравствуйте! Отчёт за октябрь будет готов в пятницу."],
    ],
  },
];

// How many conversations started on each of the last 30 days, oldest first.
const PER_DAY = [1, 2, 0, 1, 3, 2, 2, 0, 1, 2, 4, 3, 2, 1, 0, 3, 4, 2, 3, 5, 1, 1, 4, 3, 5, 4, 6, 2, 3, 5];

export function seedSample(db: Db) {
  const at = (daysAgo: number, minutes: number) =>
    new Date(Date.now() - daysAgo * 86_400_000 - minutes * 60_000).toISOString();

  const assistant = db.createAssistant({
    name: "CFO Demo",
    public_key: "pk_demo",
    description: "Kompaniyaning moliyaviy boshqaruv tizimi: hisobotlar, budjetlar va to'lovlar.",
    instructions: "Foydalanuvchiga «siz» deb murojaat qiling. / Обращайтесь к пользователю на «вы».",
    leads_enabled: 1,
    onboarded: 1,
    is_sample: 1,
  });

  KNOWLEDGE.forEach(([kind, title, content, priority], i) =>
    db.insert("knowledge", {
      id: randomUUID(),
      assistant_id: assistant.id,
      kind,
      title,
      content,
      priority,
      status: "published",
      updated_at: at(i + 1, 0),
    }),
  );

  const ids: string[] = [];
  PER_DAY.forEach((count, day) => {
    for (let i = 0; i < count; i++) {
      const { lang, turns, needsOperator } = CONVERSATIONS[ids.length % CONVERSATIONS.length];
      const daysAgo = PER_DAY.length - 1 - day;
      const start = 20 + i * 47;
      const id = randomUUID();
      const recent = daysAgo === 0;
      db.insert("conversations", {
        id,
        assistant_id: assistant.id,
        visitor: `#${id.slice(0, 4).toUpperCase()}`,
        lang,
        mode: turns.some(([role]) => role === "operator") && daysAgo < 3 ? "operator" : "ai",
        needs_operator: Number(Boolean(needsOperator) && daysAgo < 3),
        unread: Number(recent),
        created_at: at(daysAgo, start),
        updated_at: at(daysAgo, start - turns.length),
      });
      turns.forEach(([role, content, source], turn) =>
        db.addMessage(id, role, content, {
          answered: role === "assistant" ? Boolean(source) : undefined,
          sources: source ? [source] : [],
          at: at(daysAgo, start - turn),
        }),
      );
      ids.push(id);
    }
  });

  const leads = [
    ["Dilnoza (namuna)", "+998 90 000-00-01", "Debitorlik qarzi bo'yicha hisobot kerak", "new"],
    ["Андрей (пример)", "andrey@example.com", "Нужен доступ к отчётам отдела продаж", "new"],
    ["Sample user", "", "Please call me about the budget", "incomplete"],
    ["Jasur (namuna)", "+998 90 000-00-02", "Noyabr budjetini ko'rib chiqish", "reviewed"],
  ];
  leads.forEach(([name, contact, request, status], i) =>
    db.insert("leads", {
      id: randomUUID(),
      assistant_id: assistant.id,
      conversation_id: ids[ids.length - 1 - i],
      name,
      contact,
      request,
      status,
      created_at: at(i, 30),
    }),
  );
}
