import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export const LANGS = { uz: "O'zbekcha", ru: "Русский", en: "English" } as const;
export type Lang = keyof typeof LANGS;
const ORDER: Lang[] = ["uz", "ru", "en"];

/** Each entry: Uzbek, Russian, English. */
const STRINGS = {
  // Navigation
  home: ["Bosh sahifa", "Главная", "Home"],
  conversations: ["Suhbatlar", "Диалоги", "Conversations"],
  leads: ["Arizalar", "Заявки", "Requests"],
  knowledge: ["Bilimlar bazasi", "База знаний", "Knowledge base"],
  tests: ["Tekshiruv savollari", "Проверочные вопросы", "Test questions"],
  staff: ["Xodimlar", "Сотрудники", "Staff"],
  channels: ["Kanallar", "Каналы", "Channels"],
  broadcasts: ["Tarqatmalar", "Рассылки", "Broadcasts"],
  integrations: ["Integratsiyalar", "Интеграции", "Integrations"],
  settings: ["Yordamchi sozlamalari", "Настройки ассистента", "Assistant settings"],
  help: ["Yordam", "Помощь", "Help"],
  collapse: ["Yon panelni yig'ish", "Свернуть панель", "Collapse sidebar"],
  expand: ["Yon panelni ochish", "Развернуть панель", "Expand sidebar"],
  language: ["Til", "Язык", "Language"],
  logout: ["Chiqish", "Выйти", "Log out"],
  workspace: ["Ish maydoni", "Рабочее пространство", "Workspace"],
  newAssistant: ["Yangi yordamchi", "Новый ассистент", "New assistant"],
  assistantName: ["Yordamchi nomi", "Название ассистента", "Assistant name"],
  chooseAssistant: ["Yordamchini tanlash", "Выбрать ассистента", "Choose assistant"],
  demoMode: [
    "Demo rejim: Claude ulanmagan. Yordamchi bilimlar bazasidan eng mos parchani qaytaradi.",
    "Демо-режим: Claude не подключён. Ассистент показывает самый подходящий фрагмент базы знаний.",
    "Demo mode: Claude isn't connected. The assistant returns the best matching passage from the knowledge base.",
  ],
  sampleData: [
    "Bu namunaviy loyiha. Undagi barcha raqamlar va ismlar o'ylab topilgan.",
    "Это пример проекта. Все цифры и имена в нём вымышлены.",
    "This is a sample project. All figures and names in it are made up.",
  ],

  // Common
  save: ["Saqlash", "Сохранить", "Save"],
  saved: ["Saqlandi", "Сохранено", "Saved"],
  cancel: ["Bekor qilish", "Отмена", "Cancel"],
  create: ["Yaratish", "Создать", "Create"],
  add: ["Qo'shish", "Добавить", "Add"],
  edit: ["O'zgartirish", "Изменить", "Edit"],
  delete: ["O'chirish", "Удалить", "Delete"],
  close: ["Yopish", "Закрыть", "Close"],
  back: ["Orqaga", "Назад", "Back"],
  search: ["Qidirish…", "Поиск…", "Search…"],
  all: ["Barchasi", "Все", "All"],
  connect: ["Ulash", "Подключить", "Connect"],
  soon: ["Tez orada", "Скоро", "Coming soon"],
  send: ["Yuborish", "Отправить", "Send"],
  copy: ["Nusxa olish", "Копировать", "Copy"],
  copied: ["Nusxa olindi", "Скопировано", "Copied"],
  loading: ["Yuklanmoqda…", "Загрузка…", "Loading…"],
  retry: ["Qayta urinish", "Повторить", "Try again"],
  nothingFound: ["Hech narsa topilmadi", "Ничего не найдено", "Nothing found"],

  // Login
  password: ["Parol", "Пароль", "Password"],
  login: ["Kirish", "Войти", "Log in"],
  loginName: ["Login", "Логин", "Login"],
  loginHint: [
    "Asosiy parol (serverdagi ADMIN_PASSWORD) bilan kirsangiz, loginni bo'sh qoldiring.",
    "С главным паролем (ADMIN_PASSWORD на сервере) оставьте логин пустым.",
    "With the main password (ADMIN_PASSWORD on the server), leave the login empty.",
  ],
  changePassword: ["Parolni almashtirish", "Сменить пароль", "Change password"],
  currentPassword: ["Hozirgi parol", "Текущий пароль", "Current password"],
  newPassword: ["Yangi parol", "Новый пароль", "New password"],
  newPasswordSub: [
    "Almashtirmaslik uchun bo'sh qoldiring. Yangi parol bilan xodim qaytadan kiradi.",
    "Оставьте пустым, чтобы не менять. С новым паролем сотруднику придётся войти заново.",
    "Leave it empty to keep the old one. With a new password, they have to log in again.",
  ],
  passwordSub: ["Kamida 10 ta belgi", "Не меньше 10 символов", "At least 10 characters"],
  noProjects: ["Loyiha berilmagan", "Нет доступных проектов", "No projects yet"],
  noProjectsSub: [
    "Administratordan loyihani ochib berishni so'rang.",
    "Попросите администратора открыть вам проект.",
    "Ask the administrator to give you a project.",
  ],

  // Staff
  staffSub: [
    "Har bir xodim o'z logini bilan kiradi va faqat o'ziga berilgan loyihalarni ko'radi.",
    "Каждый входит под своим логином и видит только свои проекты.",
    "Everyone logs in with their own login and sees only their own projects.",
  ],
  noStaff: ["Hali xodimlar yo'q", "Сотрудников пока нет", "No staff yet"],
  addStaff: ["Xodim qo'shish", "Добавить сотрудника", "Add a person"],
  staffName: ["Ismi", "Имя", "Name"],
  loginNameSub: [
    "Lotin harflari, raqamlar va . _ @ + - belgilari. Email ham bo'ladi.",
    "Латинские буквы, цифры и знаки . _ @ + -. Можно email.",
    "Latin letters, digits and . _ @ + -. An email address works too.",
  ],
  role: ["Roli", "Роль", "Role"],
  roleOperator: ["Operator", "Оператор", "Operator"],
  roleOperatorSub: [
    "Suhbatlarda javob beradi va arizalarni ko'radi.",
    "Отвечает в диалогах и видит заявки.",
    "Answers conversations and sees the requests.",
  ],
  roleManager: ["Menejer", "Менеджер", "Manager"],
  roleManagerSub: [
    "Bundan tashqari bilimlar, tekshiruv savollari, kanallar va sozlamalarni o'zgartiradi.",
    "Ещё меняет знания, проверочные вопросы, каналы и настройки.",
    "Also changes the knowledge, test questions, channels and settings.",
  ],
  projects: ["Loyihalar", "Проекты", "Projects"],
  giveAccess: [
    "Buni xodimga yuboring. Parolni keyin ko'rib bo'lmaydi, faqat almashtirish mumkin.",
    "Передайте это сотруднику. Потом пароль нельзя посмотреть, только сменить.",
    "Pass this on to them. The password can't be looked up later, only changed.",
  ],

  // Test questions
  noTests: ["Hali tekshiruv savollari yo'q", "Проверочных вопросов пока нет", "No test questions yet"],
  noTestsSub: [
    "Foydalanuvchilar so'raydigan savollarni qo'shing. Hujjatlarni o'zgartirgandan keyin tekshirib, javoblar yomonlashmaganini ko'rasiz.",
    "Добавьте вопросы, которые задают пользователи. Изменив документы, запустите проверку и увидите, не стали ли ответы хуже.",
    "Add questions that your users ask. After you change the documents, run them to see whether the answers got worse.",
  ],
  addQuestions: ["Savol qo'shish", "Добавить вопросы", "Add questions"],
  runTests: ["Tekshirish", "Запустить проверку", "Run the check"],
  testsRunning: ["Tekshirilmoqda:", "Идёт проверка:", "Checking:"],
  testsWaiting: [
    "Hujjatlar qidiruvga tayyorlanmoqda, tekshiruv shundan keyin boshlanadi:",
    "Документы готовятся к поиску, проверка начнётся после этого:",
    "The documents are being prepared for the search. The check starts after that:",
  ],
  testsDemo: [
    "Claude ulanmagan. Hozir faqat javob topilgan-topilmagani tekshiriladi, to'g'riligi emas.",
    "Claude не подключён. Пока проверяется только, нашёлся ли ответ, а не верен ли он.",
    "Claude isn't connected. For now this only checks whether an answer was found, not whether it is right.",
  ],
  testsRight: ["tekshiruvdan o'tdi", "прошли проверку", "passed"],
  testsPassed: ["O'tdi", "Прошли", "Passed"],
  testsEarlier: ["Oldingi tekshiruvlar", "Прошлые проверки", "Earlier checks"],
  testsWorse: ["O'tgan safardan yomon", "Хуже, чем в прошлый раз", "Worse than last time"],
  testsWrong: ["E'tibor kerak", "Требуют внимания", "Need attention"],
  testPassed: ["To'g'ri", "Верно", "Right"],
  testFound: ["Javob topildi", "Ответ найден", "Answer found"],
  testFailed: ["Noto'g'ri", "Неверно", "Wrong"],
  testUnchecked: ["Tekshirilmadi", "Не проверено", "Not checked"],
  testNew: ["Yangi", "Новый", "New"],
  testWorse: ["Yomonlashdi", "Стало хуже", "Got worse"],
  rightAnswer: ["To'g'ri javob", "Правильный ответ", "Right answer"],
  rightAnswerSub: [
    "Asosiysini o'z so'zingiz bilan yozing. Bo'sh qolsa, faqat javob topilgani tekshiriladi.",
    "Главное своими словами. Если пусто, проверяется только, что ответ нашёлся.",
    "The main points, in your own words. If empty, it only checks that an answer was found.",
  ],
  givenAnswer: ["Yordamchi javobi", "Ответ ассистента", "The assistant's answer"],
  testReason: ["Izoh", "Пояснение", "Why"],
  mustNotKnow: [
    "Yordamchi buni bilmasligini aytishi kerak",
    "Ассистент должен сказать, что не знает",
    "The assistant has to say that it doesn't know",
  ],
  mustNotKnowSub: [
    "Hujjatlarda yo'q narsalar yoki boshqa loyiha haqidagi savollar uchun.",
    "Для вопросов, которых нет в документах, или о другом проекте.",
    "For questions that the documents don't cover, or about another project.",
  ],
  testAnsweredUnknown: [
    "Bilmasligini aytishi kerak edi, lekin javob berdi.",
    "Должен был сказать, что не знает, но ответил.",
    "It should have said that it doesn't know, but it gave an answer.",
  ],
  testNoAnswer: [
    "Hujjatlardan javob topmadi.",
    "Не нашёл ответа в документах.",
    "It didn't find an answer in the documents.",
  ],
  testFoundOnly: [
    "Javob topildi. To'g'riligini tekshirish uchun to'g'ri javobni yozing.",
    "Ответ нашёлся. Чтобы проверять, верен ли он, добавьте правильный ответ.",
    "It found an answer. Add the right answer to check whether it is correct.",
  ],
  testNoClaude: [
    "Javob topildi, lekin uni solishtirish uchun Claude kerak.",
    "Ответ нашёлся, но сравнить его может только Claude.",
    "It found an answer, but comparing it needs Claude.",
  ],
  testUnavailable: [
    "Claude javob bermadi. Keyinroq yana tekshiring.",
    "Claude не ответил. Запустите проверку позже.",
    "Claude didn't respond. Run the check again later.",
  ],
  oneByOne: ["Bittalab", "По одному", "One by one"],
  manyAtOnce: ["Ro'yxat bilan", "Списком", "As a list"],
  questionList: ["Savollar", "Вопросы", "Questions"],
  questionListSub: [
    "Har qatorda bitta savol. To'g'ri javobni | belgisidan keyin yozing yoki Excel'dan ikki ustunni nusxalang.",
    "По одному в строке. Правильный ответ после знака | или скопируйте два столбца из Excel.",
    "One on each line. Put the right answer after a | sign, or copy two columns from Excel.",
  ],
  questionListExample: [
    "Oy qachon yopiladi? | 5-ish kunida",
    "Когда закрывается месяц? | На 5-й рабочий день",
    "When is the month closed? | On the 5th working day",
  ],

  // Home
  onboardTitle: ["Loyihangiz haqida aytib bering", "Расскажите о своём проекте", "Tell us about your project"],
  onboardSub: [
    "Tizim nima qiladi, unda qanday hisobotlar bor, foydalanuvchilar nimani so'raydi.",
    "Что делает система, какие в ней отчёты, о чём спрашивают пользователи.",
    "What the system does, which reports it has, what its users ask about.",
  ],
  onboardPlaceholder: [
    "Masalan: Savdo kompaniyasining moliya tizimi. Tushum, xarajat va budjet hisobotlari bor. Oy 5-ish kunida yopiladi. 100 mln so'mdan yuqori to'lovni bosh direktor tasdiqlaydi.",
    "Например: Финансовая система торговой компании. Есть отчёты по выручке, расходам и бюджету. Месяц закрывается на 5-й рабочий день. Платежи больше 100 млн сум утверждает генеральный директор.",
    "For example: The finance system of a trading company. It has revenue, expense and budget reports. The month closes on the 5th working day. The CEO approves payments above 100 mln UZS.",
  ],
  onboardHint: [
    "Bu matn bilimlar bazasiga qo'shiladi. Keyin fayl va boshqa matnlarni ham qo'shishingiz mumkin.",
    "Этот текст попадёт в базу знаний. Потом можно добавить файлы и другие тексты.",
    "This text goes into the knowledge base. You can add files and more texts later.",
  ],
  createAssistant: ["Yordamchini yaratish", "Создать ассистента", "Create assistant"],
  skip: ["O'tkazib yuborish", "Пропустить", "Skip"],
  aboutProject: ["Loyiha haqida", "О проекте", "About the project"],
  period: ["Davr", "Период", "Period"],
  days: ["kun", "дней", "days"],
  answeredShare: ["Javob topilgan", "Ответ найден", "Answer found"],
  ofReplies: ["ta javobdan", "ответов всего", "replies in total"],
  waiting: ["Operatorni kutmoqda", "Ждут оператора", "Waiting for an operator"],
  now: ["hozir", "сейчас", "right now"],
  newLeads: ["Yangi arizalar", "Новые заявки", "New requests"],
  perDay: ["Kunlik suhbatlar", "Диалоги по дням", "Conversations per day"],
  asTable: ["Jadval ko'rinishida", "Показать таблицей", "Show as a table"],
  date: ["Sana", "Дата", "Date"],
  unanswered: ["Javobsiz qolgan savollar", "Вопросы без ответа", "Questions without an answer"],
  unansweredSub: [
    "Bu savollarga bilimlar bazasida javob topilmadi.",
    "На эти вопросы в базе знаний не нашлось ответа.",
    "The knowledge base had no answer to these.",
  ],
  noUnanswered: ["Hamma savollarga javob topilgan", "На все вопросы нашёлся ответ", "Every question got an answer"],
  addAnswer: ["Javob qo'shish", "Добавить ответ", "Add an answer"],

  // Conversations
  withOperator: ["Operatorda", "У оператора", "With operator"],
  unread: ["O'qilmagan", "Непрочитанные", "Unread"],
  readAll: ["Hammasini o'qilgan deb belgilash", "Отметить все прочитанными", "Mark all as read"],
  noConversations: ["Hozircha suhbatlar yo'q", "Диалогов пока нет", "No conversations yet"],
  noConversationsSub: [
    "Chatni loyihangizga joylang, birinchi suhbatlar shu yerda paydo bo'ladi.",
    "Установите чат в свой проект, и первые диалоги появятся здесь.",
    "Add the chat to your project and the first conversations will appear here.",
  ],
  installChat: ["Chatni o'rnatish", "Установить чат", "Install the chat"],
  pickConversation: ["Suhbatni tanlang", "Выберите диалог", "Choose a conversation"],
  visitor: ["Foydalanuvchi", "Пользователь", "User"],
  takeOver: ["Suhbatni olish", "Взять диалог", "Take over"],
  returnToAi: ["AI'ga qaytarish", "Вернуть AI", "Return to AI"],
  replyPlaceholder: ["Javob yozing…", "Напишите ответ…", "Write a reply…"],
  replyNote: [
    "Javob yuborsangiz, suhbat sizga o'tadi va AI javob bermay turadi.",
    "Когда вы ответите, диалог перейдёт к вам, и AI перестанет отвечать.",
    "When you reply, the conversation moves to you and the AI stops answering.",
  ],
  operator: ["Operator", "Оператор", "Operator"],
  sources: ["Manba", "Источник", "Source"],
  noAnswerFound: ["Javob topilmadi", "Ответ не найден", "No answer found"],

  // Requests
  statusNew: ["Yangi", "Новая", "New"],
  statusReviewed: ["Ko'rib chiqilgan", "Рассмотрена", "Reviewed"],
  statusIncomplete: ["To'liq emas", "Неполная", "Incomplete"],
  downloadCsv: ["CSV yuklab olish", "Скачать CSV", "Download CSV"],
  leadsOff: ["Arizalarni yig'ish o'chirilgan", "Сбор заявок выключен", "Collecting requests is off"],
  leadsOffSub: [
    "Arizalarni bu yerda ko'rish uchun yordamchi sozlamalarida ularni yig'ishni yoqing.",
    "Чтобы видеть заявки здесь, включите их сбор в настройках ассистента.",
    "To see requests here, turn on collecting them in the assistant settings.",
  ],
  openSettings: ["Yordamchi sozlamalarini ochish", "Открыть настройки ассистента", "Open assistant settings"],
  noLeads: ["Arizalar yo'q", "Заявок нет", "No requests"],
  noLeadsSub: [
    "Foydalanuvchi chatda ariza qoldirsa, u shu yerda ko'rinadi.",
    "Когда пользователь оставит заявку в чате, она появится здесь.",
    "When a user leaves a request in the chat, it appears here.",
  ],
  name: ["Ism", "Имя", "Name"],
  contact: ["Aloqa", "Контакт", "Contact"],
  request: ["Ariza", "Заявка", "Request"],
  status: ["Holati", "Статус", "Status"],
  openConversation: ["Suhbatni ochish", "Открыть диалог", "Open conversation"],

  // Knowledge
  texts: ["Matnlar", "Тексты", "Texts"],
  files: ["Fayllar", "Файлы", "Files"],
  exactAnswers: ["Aniq javoblar", "Точные ответы", "Exact answers"],
  sites: ["Saytlar", "Сайты", "Websites"],
  addKnowledge: ["Bilim qo'shish", "Добавить знания", "Add knowledge"],
  test: ["Sinash", "Проверить", "Test"],
  noKnowledge: ["Yordamchida javob berish uchun ma'lumot yo'q", "Ассистенту пока не из чего отвечать", "The assistant has nothing to answer from"],
  searchPreparing: [
    "Ma'no bo'yicha qidiruv tayyorlanmoqda. Ungacha yordamchi faqat so'zlar bo'yicha qidiradi. Tayyor:",
    "Поиск по смыслу готовится. Пока ассистент ищет только по словам. Готово:",
    "Search by meaning is being prepared. Until then the assistant searches by words only. Ready:",
  ],
  searchFailed: [
    "Ma'no bo'yicha qidiruv ishlamayapti, yordamchi faqat so'zlar bo'yicha qidiradi. Sababi server jurnalida yozilgan.",
    "Поиск по смыслу не работает, ассистент ищет только по словам. Причина записана в журнале сервера.",
    "Search by meaning isn't working, so the assistant searches by words only. The server log says why.",
  ],
  noKnowledgeSub: [
    "Hisobot yuklang, matn yozing yoki sayt qo'shing: yordamchi shular asosida javob beradi.",
    "Загрузите отчёт, напишите текст или добавьте сайт: ассистент будет отвечать по ним.",
    "Upload a report, write a text or add a website, and the assistant will answer from them.",
  ],
  textSub: ["Tartib, qoida yoki hisobotni yozing", "Напишите порядок, правило или отчёт", "Write down a procedure, rule or report"],
  fileSub: ["PDF, Word, Excel, CSV, TXT", "PDF, Word, Excel, CSV, TXT", "PDF, Word, Excel, CSV, TXT"],
  qaSub: ["Shu savolga doim bir xil javob", "На этот вопрос всегда один и тот же ответ", "Always the same reply to this question"],
  siteSub: ["Ochiq sahifadan matn olish", "Взять текст с открытой страницы", "Take the text of a public page"],
  siteUrl: ["Sahifa manzili", "Адрес страницы", "Page address"],
  untitled: ["Nomsiz", "Без названия", "Untitled"],
  question: ["Savol", "Вопрос", "Question"],
  answerText: ["Javob matni", "Текст ответа", "Reply text"],
  textBody: ["Matnni yozing…", "Введите текст…", "Write the text…"],
  priority: ["Ustuvorlik", "Приоритет", "Priority"],
  publish: ["Nashr etish", "Опубликовать", "Publish"],
  published: ["Nashr etilgan", "Опубликовано", "Published"],
  draft: ["Qoralama", "Черновик", "Draft"],
  saveDraft: ["Qoralama saqlash", "Сохранить черновик", "Save draft"],
  unpublish: ["Nashrdan olish", "Снять с публикации", "Unpublish"],
  confirmDelete: ["O'chirilsinmi? Buni ortga qaytarib bo'lmaydi.", "Удалить? Отменить это нельзя.", "Delete this? It can't be undone."],
  liveData: ["Jonli ma'lumotlar", "Живые данные", "Live data"],
  liveDataSub: [
    "Loyihangiz ochiq sahifadagi raqamlarni yordamchiga o'zi berishi mumkin. Buning uchun bir qator kod yetarli.",
    "Ваш проект может сам передавать ассистенту цифры с открытой страницы. Достаточно одной строки кода.",
    "Your project can pass the figures on the open page to the assistant. It takes one line of code.",
  ],

  // Test panel
  testTitle: ["Yordamchini sinash", "Проверка ассистента", "Test the assistant"],
  testSub: [
    "Bu suhbat saqlanmaydi va statistikaga kirmaydi.",
    "Этот диалог не сохраняется и не попадает в статистику.",
    "This conversation isn't saved or counted in the statistics.",
  ],
  askSomething: ["Savol yozing…", "Напишите вопрос…", "Ask something…"],
  thinking: ["Javob yozilmoqda…", "Пишу ответ…", "Writing a reply…"],

  // Channels
  channelsSub: ["Yordamchingizni aloqa kanallariga ulang", "Подключите ассистента к каналам связи", "Connect your assistant to channels"],
  site: ["Sayt yoki ilova", "Сайт или приложение", "Website or app"],
  siteChannelSub: [
    "Bitta skript bilan istalgan CFO loyihasiga joylang",
    "Установите в любой CFO-проект одним скриптом",
    "Add it to any CFO project with one script",
  ],
  ready: ["Tayyor", "Готово", "Ready"],
  installSub: [
    "Bu kodni sahifaning </body> tegidan oldin joylang.",
    "Вставьте этот код на страницу перед тегом </body>.",
    "Paste this code into the page, before the </body> tag.",
  ],
  step1: ["1. Skriptni joylang", "1. Вставьте скрипт", "1. Add the script"],
  step2: ["2. Sahifadagi raqamlarni bering (ixtiyoriy)", "2. Передайте данные страницы (необязательно)", "2. Pass the page's figures (optional)"],
  step2Sub: [
    "Yordamchi shu raqamlar bo'yicha ham javob beradi. Faqat foydalanuvchi ko'rishi mumkin bo'lgan ma'lumotni bering.",
    "Ассистент сможет отвечать и по этим цифрам. Передавайте только то, что пользователю можно видеть.",
    "The assistant can then answer from these figures too. Pass only what the user is allowed to see.",
  ],
  allowedSites: ["Ruxsat berilgan saytlar", "Разрешённые сайты", "Allowed websites"],
  allowedSitesSub: [
    "Har qatorda bitta domen, masalan cfo.example.com. Bo'sh qolsa, chat istalgan saytda ishlaydi.",
    "По одному домену в строке, например cfo.example.com. Если пусто, чат работает на любом сайте.",
    "One domain per line, for example cfo.example.com. If empty, the chat works on any website.",
  ],
  openDemo: ["Namuna sahifani ochish", "Открыть пример страницы", "Open the sample page"],
  privacyNote: [
    "Chatni ochgan har bir kishi bilimlar bazasidagi hamma narsa haqida so'rashi mumkin. Maxfiy ma'lumotni faqat login bilan himoyalangan loyihalarda ishlating.",
    "Любой, кто открыл чат, может спросить обо всём, что есть в базе знаний. Используйте закрытые данные только в проектах со входом по паролю.",
    "Anyone who can open the chat can ask about everything in the knowledge base. Use confidential data only in projects that require a login.",
  ],

  // The CFO.uz web app
  cfoApp: ["CFO.uz ilovasi", "Приложение CFO.uz", "CFO.uz app"],
  cfoSub: [
    "Ilovaning o'z chati va turlari savollarni shu yordamchiga yuboradi",
    "Собственный чат и туры приложения отправляют вопросы этому ассистенту",
    "The app's own chat and tours send their questions to this assistant",
  ],
  cfoIntro: [
    "Yordamchi CFO.uz Bilimlar bazasidagi maqolalarni o'qib oladi va ilova chatidagi savollarga shular asosida javob beradi. Faqat ilovaga kirgan foydalanuvchilar so'ray oladi.",
    "Ассистент скопирует статьи из Базы знаний CFO.uz и будет отвечать по ним в чате приложения. Спрашивать смогут только те, кто вошёл в приложение.",
    "The assistant copies the articles of the CFO.uz Knowledge Base and answers from them in the app's chat. Only people who are signed in to the app can ask.",
  ],
  cfoStep1: ["1. cfo-web sozlamasiga qo'shing", "1. Добавьте в настройки cfo-web", "1. Add this to the cfo-web settings"],
  cfoStep1Sub: [
    "O'z kompyuteringizda .env.local fayliga, serverda esa ilovani yig'ish o'zgaruvchilariga.",
    "На своём компьютере в файл .env.local, на сервере в переменные сборки приложения.",
    "On your computer it goes into .env.local, on a server into the app's build variables.",
  ],
  cfoStep2: ["2. Manzilga ruxsat bering", "2. Разрешите адрес", "2. Allow the address"],
  cfoStep2Sub: [
    "cfo-web ichidagi index.html faylida connect-src ro'yxatida shu manzil bo'lishi kerak. Bo'lmasa, brauzer so'rovni to'xtatadi.",
    "Этот адрес должен быть в списке connect-src в файле index.html проекта cfo-web. Иначе браузер заблокирует запрос.",
    "This address has to be in the connect-src list in cfo-web's index.html. Otherwise the browser blocks the request.",
  ],
  cfoKnowledge: ["Bilimlar bazasi", "База знаний", "Knowledge Base"],
  cfoKnowledgeSub: [
    "Maqolalar har soatda yangilanadi. Ularni CFO.uz ichida tahrirlang: bu yerdagi matn keyingi yangilanishda almashadi.",
    "Статьи обновляются каждый час. Редактируйте их в CFO.uz: текст, изменённый здесь, заменится при следующем обновлении.",
    "The articles are updated every hour. Edit them in CFO.uz: text changed here is replaced at the next update.",
  ],
  cfoArticles: ["Maqolalar", "Статьи", "Articles"],
  cfoDisconnect: ["Uzish", "Отключить", "Disconnect"],
  updated: ["Yangilandi", "Обновлено", "Updated"],
  updateNow: ["Hozir yangilash", "Обновить сейчас", "Update now"],

  // Telegram
  notConnected: ["Ulanmagan", "Не подключён", "Not connected"],
  connected: ["Ulangan", "Подключён", "Connected"],
  hasProblem: ["Xatolik bor", "Есть ошибка", "Has a problem"],
  manage: ["Boshqarish", "Управлять", "Manage"],
  telegramSub: ["Yordamchi Telegram botingiz orqali javob beradi", "Ассистент отвечает через вашего бота в Telegram", "The assistant answers through your Telegram bot"],
  telegramSteps: [
    "Telegramda @BotFather'ni oching, /newbot buyrug'ini yuboring va bergan tokenini shu yerga joylang.",
    "Откройте в Telegram @BotFather, отправьте /newbot и вставьте сюда полученный токен.",
    "Open @BotFather in Telegram, send /newbot and paste the token it gives you here.",
  ],
  botToken: ["Bot tokeni", "Токен бота", "Bot token"],
  telegramAccess: ["Kim foydalana oladi", "Кто может пользоваться", "Who can use it"],
  accessApproval: ["Faqat men tasdiqlaganlar", "Только те, кого я одобрю", "Only people I approve"],
  accessApprovalSub: ["Yangi odam yozsa, u quyidagi ro'yxatda paydo bo'ladi.", "Новый человек появится в списке ниже.", "A new person appears in the list below."],
  accessOpen: ["Hamma", "Все", "Everyone"],
  accessOpenSub: [
    "Botni topgan har kim bilimlar bazasidagi hamma narsa haqida so'rashi mumkin.",
    "Любой, кто найдёт бота, сможет спросить обо всём, что есть в базе знаний.",
    "Anyone who finds the bot can ask about everything in the knowledge base.",
  ],
  people: ["Odamlar", "Люди", "People"],
  noPeople: ["Hali hech kim yozmagan. Botni ochib, /start yuboring.", "Пока никто не писал. Откройте бота и отправьте /start.", "Nobody has written yet. Open the bot and send /start."],
  approve: ["Ruxsat berish", "Разрешить", "Approve"],
  block: ["Bloklash", "Заблокировать", "Block"],
  personPending: ["Kutmoqda", "Ждёт", "Waiting"],
  personApproved: ["Ruxsat berilgan", "Есть доступ", "Approved"],
  personBlocked: ["Bloklangan", "Заблокирован", "Blocked"],
  notifyPerson: ["Operator kerak bo'lsa, xabar berish", "Сообщать, когда нужен оператор", "Notify when an operator is needed"],
  disconnect: ["Botni uzish", "Отключить бота", "Disconnect bot"],

  // Not built yet
  broadcastsTitle: ["Tarqatmalar hali ishlamaydi", "Рассылки пока не работают", "Broadcasts aren't available yet"],
  broadcastsSub: [
    "Ko'p odamga birdaniga xabar yuborish keyinroq qo'shiladi.",
    "Отправку сообщений сразу многим людям мы добавим позже.",
    "Sending a message to many people at once will be added later.",
  ],
  integrationsSub: [
    "Tashqi tizimlar hali ulanmagan. Hozircha ma'lumotni fayl qilib yuklang yoki skript orqali bering.",
    "Внешние системы пока не подключаются. Загружайте данные файлом или передавайте через скрипт.",
    "External systems can't be connected yet. For now, upload data as a file or pass it through the script.",
  ],
  oneCSub: ["Hisob-kitob va qoldiqlar", "Проводки и остатки", "Accounting entries and balances"],
  sheetsSub: ["Jadvaldagi budjet va rejalar", "Бюджеты и планы из таблиц", "Budgets and plans from spreadsheets"],
  crmSub: ["Bitimlar va arizalar", "Сделки и заявки", "Deals and requests"],
  notionSub: ["Hujjatlar va qoidalar", "Документы и регламенты", "Documents and policies"],
  apiSub: ["O'z tizimingizdan jonli raqamlar", "Живые цифры из вашей системы", "Live figures from your own system"],
  yourApi: ["O'z API'ingiz", "Ваш API", "Your own API"],

  // Settings
  general: ["Umumiy", "Общее", "General"],
  description: ["Loyiha tavsifi", "Описание проекта", "Project description"],
  descriptionSub: ["Yordamchi qayerda ishlayotganini shundan biladi.", "Из него ассистент понимает, где он работает.", "This tells the assistant where it is working."],
  instructions: ["Qo'shimcha ko'rsatmalar", "Дополнительные указания", "Extra instructions"],
  instructionsSub: ["Masalan, ohang yoki gapirilmaydigan mavzular.", "Например, тон или темы, которых не касаться.", "For example, the tone, or topics to stay away from."],
  look: ["Chat ko'rinishi", "Вид чата", "Chat appearance"],
  welcome: ["Salomlashish matni", "Приветствие", "Welcome message"],
  welcomeSub: [
    "Bo'sh qolsa, foydalanuvchi tilidagi standart matn chiqadi.",
    "Если пусто, показывается стандартный текст на языке пользователя.",
    "If empty, a standard text in the user's language is shown.",
  ],
  color: ["Rang", "Цвет", "Colour"],
  defaultLang: ["Chat tili", "Язык чата", "Chat language"],
  collectLeads: ["Arizalarni yig'ish", "Собирать заявки", "Collect requests"],
  collectLeadsSub: ["Chatda «Ariza qoldirish» tugmasi chiqadi.", "В чате появится кнопка «Оставить заявку».", "Shows a “Leave a request” button in the chat."],
  deleteAssistant: ["Yordamchini o'chirish", "Удалить ассистента", "Delete assistant"],
  deleteAssistantSub: [
    "Suhbatlar, arizalar va bilimlar bazasi ham o'chadi.",
    "Диалоги, заявки и база знаний тоже удалятся.",
    "Its conversations, requests and knowledge base are deleted too.",
  ],

  // Help
  help1: ["Bilim qo'shing", "Добавьте знания", "Add knowledge"],
  help1Sub: ["Hisobot, tartib va tez-tez beriladigan savollarni yuklang.", "Загрузите отчёты, регламенты и частые вопросы.", "Upload reports, procedures and common questions."],
  help2: ["Yordamchini sinang", "Проверьте ассистента", "Test the assistant"],
  help2Sub: ["Bilimlar bazasida «Sinash» tugmasini bosing. Doimiy tekshiruv uchun «Tekshiruv savollari»ni to'ldiring.", "Нажмите «Проверить» в базе знаний. Для постоянной проверки заполните «Проверочные вопросы».", "Press “Test” in the knowledge base. To check it again and again, fill in “Test questions”."],
  help3: ["Loyihaga joylang", "Установите в проект", "Add it to your project"],
  help3Sub: ["«Kanallar» bo'limidan skriptni oling.", "Возьмите скрипт в разделе «Каналы».", "Get the script from “Channels”."],
  help4: ["Suhbatlarni kuzating", "Следите за диалогами", "Follow the conversations"],
  help4Sub: ["Javobsiz savollarga javob qo'shib boring.", "Добавляйте ответы на вопросы, где их не нашлось.", "Add answers to the questions that had none."],

  // Errors
  err_default: ["Nimadir ishlamadi. Qayta urinib ko'ring.", "Что-то не сработало. Попробуйте ещё раз.", "Something went wrong. Try again."],
  err_network: ["Server javob bermayapti. Internetni tekshiring.", "Сервер не отвечает. Проверьте интернет.", "The server isn't responding. Check your connection."],
  err_wrong_password: ["Parol noto'g'ri", "Неверный пароль", "Wrong password"],
  err_wrong_login: ["Login yoki parol noto'g'ri", "Неверный логин или пароль", "Wrong login or password"],
  err_login_taken: ["Bu login band. Boshqasini tanlang.", "Этот логин занят. Выберите другой.", "That login is taken. Choose another."],
  err_forbidden: ["Bunga ruxsatingiz yo'q.", "У вас нет доступа к этому.", "You don't have access to this."],
  err_too_many_questions: ["Bitta loyihada ko'pi bilan 200 ta savol bo'ladi.", "В одном проекте может быть не больше 200 вопросов.", "A project can have 200 questions at most."],
  err_too_many_requests: ["Urinishlar juda ko'p. Birozdan keyin qayta urining.", "Слишком много попыток. Попробуйте позже.", "Too many attempts. Try again later."],
  err_unsupported_file: ["Bu turdagi fayl qo'llanmaydi. PDF, DOCX, XLSX, CSV, TXT, MD yoki JSON yuklang.", "Этот тип файла не поддерживается. Загрузите PDF, DOCX, XLSX, CSV, TXT, MD или JSON.", "This file type isn't supported. Upload a PDF, DOCX, XLSX, CSV, TXT, MD or JSON file."],
  err_unreadable_file: ["Faylni o'qib bo'lmadi. U buzilgan yoki parol bilan himoyalangan bo'lishi mumkin.", "Не удалось прочитать файл. Возможно, он повреждён или защищён паролем.", "The file couldn't be read. It may be damaged or password-protected."],
  err_empty_file: ["Faylda matn yo'q. Skanerlangan PDF o'qilmaydi.", "В файле нет текста. Отсканированные PDF не читаются.", "The file has no text. Scanned PDFs can't be read."],
  err_too_large: ["Fayl juda katta. Eng ko'pi 12 MB.", "Файл слишком большой. Максимум 12 МБ.", "The file is too large. The maximum is 12 MB."],
  err_knowledge_full: ["Bilimlar bazasi to'lgan. Avval keraksizini o'chiring.", "База знаний заполнена. Сначала удалите лишнее.", "The knowledge base is full. Delete something first."],
  err_bad_url: ["Manzil noto'g'ri. U https:// bilan boshlanib, ochiq saytga olib borishi kerak.", "Неверный адрес. Он должен начинаться с https:// и вести на открытый сайт.", "That address doesn't work. It has to start with https:// and lead to a public website."],
  err_site_unreachable: ["Sahifani ochib bo'lmadi", "Не удалось открыть страницу", "The page couldn't be opened"],
  err_telegram_token: ["Token noto'g'ri yoki bekor qilingan. @BotFather'dan yangisini oling.", "Токен неверный или отозван. Возьмите новый у @BotFather.", "The token is wrong or was revoked. Get a new one from @BotFather."],
  err_telegram_in_use: ["Bu botdan boshqa dastur yoki yordamchi foydalanyapti. @BotFather'da yangi bot yarating.", "Этого бота использует другая программа или ассистент. Создайте нового в @BotFather.", "Another program or assistant is using this bot. Create a new one in @BotFather."],
  err_telegram_network: ["Telegram javob bermayapti. Server api.telegram.org'ga ulana olishini tekshiring.", "Telegram не отвечает. Проверьте, что серверу доступен api.telegram.org.", "Telegram isn't responding. Check that the server can reach api.telegram.org."],
  err_telegram_blocked: ["Yuborilmadi: foydalanuvchi botni bloklagan.", "Не отправлено: пользователь заблокировал бота.", "Not sent: the user has blocked the bot."],
  err_telegram_not_connected: ["Yuborilmadi: Telegram bot uzilgan.", "Не отправлено: бот Telegram отключён.", "Not sent: the Telegram bot is disconnected."],
  err_cfo_knowledge: ["CFO.uz Bilimlar bazasini o'qib bo'lmadi. Avvalgi maqolalar o'z joyida, bir soatdan keyin yana urinib ko'riladi.", "Не удалось прочитать Базу знаний CFO.uz. Прежние статьи на месте, следующая попытка через час.", "The CFO.uz Knowledge Base couldn't be read. The earlier articles are still in place, and the next try is in an hour."],
  err_empty_site: ["Sahifada matn topilmadi", "На странице не нашлось текста", "The page has no text"],
} satisfies Record<string, [uz: string, ru: string, en: string]>;

export type StringKey = keyof typeof STRINGS;
type Translate = (key: StringKey) => string;

const Context = createContext<{ lang: Lang; setLang: (lang: Lang) => void; t: Translate } | null>(null);

function initialLang(): Lang {
  const saved = localStorage.getItem("lang") ?? navigator.language.slice(0, 2);
  return saved in LANGS ? (saved as Lang) : "uz";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState(initialLang);
  useEffect(() => {
    localStorage.setItem("lang", lang);
    document.documentElement.lang = lang;
  }, [lang]);
  const t: Translate = (key) => STRINGS[key][ORDER.indexOf(lang)];
  return <Context value={{ lang, setLang, t }}>{children}</Context>;
}

export function useI18n() {
  const value = useContext(Context);
  if (!value) throw new Error("useI18n needs I18nProvider");
  return value;
}

export function errorKey(code: string): StringKey {
  const key = `err_${code}`;
  return key in STRINGS ? (key as StringKey) : "err_default";
}

const LOCALES: Record<Lang, string> = { uz: "uz-Latn-UZ", ru: "ru-RU", en: "en-GB" };
// Chrome has no Uzbek month names and prints "M12" instead.
const UZ_MONTHS = ["yan", "fev", "mar", "apr", "may", "iyn", "iyl", "avg", "sen", "okt", "noy", "dek"];

export function useFormat() {
  const { lang } = useI18n();
  const locale = LOCALES[lang];
  return {
    number: (n: number) => n.toLocaleString(locale),
    /** A calendar day as the server counts it, in UTC. */
    day: (iso: string) => {
      const date = new Date(iso);
      return lang === "uz"
        ? `${date.getUTCDate()}-${UZ_MONTHS[date.getUTCMonth()]}`
        : date.toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" });
    },
    /** A moment in the reader's own time zone. */
    time: (iso: string) => {
      const date = new Date(iso);
      const clock = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      const day =
        lang === "uz"
          ? `${date.getDate()}-${UZ_MONTHS[date.getMonth()]}`
          : date.toLocaleDateString(locale, { day: "numeric", month: "short" });
      return `${day}, ${clock}`;
    },
  };
}
