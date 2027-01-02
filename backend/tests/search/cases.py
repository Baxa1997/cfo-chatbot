"""
Documents and questions for measuring the knowledge search. Everything is made up.
Several documents differ only in their period or topic, because those are the easy ones to confuse.
"""

DOCUMENTS: dict[str, tuple[str, str]] = {
    "pnlQ2": (
        "Moliyaviy natijalar, 2026-yil II chorak",
        """\
Tushum: 4 310 mln so'm.
Tannarx: 2 540 mln so'm.
Yalpi foyda: 1 770 mln so'm.
Operatsion xarajatlar: 1 210 mln so'm.
Sof foyda: 455 mln so'm.""",
    ),
    "pnlQ3": (
        "Moliyaviy natijalar, 2026-yil III chorak",
        """\
Tushum: 4 820 mln so'm.
Tannarx: 2 750 mln so'm.
Yalpi foyda: 2 070 mln so'm.
Operatsion xarajatlar: 1 290 mln so'm.
Sof foyda: 640 mln so'm.""",
    ),
    "cashAug": (
        "Движение денежных средств, август 2026",
        """\
Остаток на начало месяца: 980 млн сум.
Поступления от клиентов: 1 540 млн сум.
Платежи поставщикам: 890 млн сум.
Зарплата и налоги: 400 млн сум.
Остаток на конец месяца: 1 150 млн сум.""",
    ),
    "cashSep": (
        "Движение денежных средств, сентябрь 2026",
        """\
Остаток на начало месяца: 1 150 млн сум.
Поступления от клиентов: 1 680 млн сум.
Платежи поставщикам: 940 млн сум.
Зарплата и налоги: 410 млн сум.
Остаток на конец месяца: 1 360 млн сум.""",
    ),
    "budgetDept": (
        "Budget 2026 by department",
        """\
Sales: 1,400 mln UZS, 71% used.
Marketing: 620 mln UZS, 84% used.
IT: 540 mln UZS, 63% used.
Administration: 780 mln UZS, 74% used.""",
    ),
    "budgetPlan": (
        "Budget 2027 planning calendar",
        """\
Department heads send their requests by 20 October.
Finance puts the draft together by 10 November.
The CEO approves the final version by 15 December.""",
    ),
    "payApproval": (
        "To'lovlarni tasdiqlash tartibi",
        """\
10 mln so'mgacha bo'lgan to'lovni bo'lim rahbari tasdiqlaydi.
10 mln so'mdan 100 mln so'mgacha bo'lgan to'lovni moliya direktori tasdiqlaydi.
100 mln so'mdan yuqori to'lov uchun bosh direktor imzosi ham kerak.""",
    ),
    "monthClose": (
        "Как закрыть месяц",
        """\
Проверьте, что все первичные документы загружены, сверьте банк и кассу, затем нажмите «Закрыть период» в разделе «Отчёты».
Срок: 5-й рабочий день следующего месяца.""",
    ),
    "reportAccess": (
        "Who can see the reports",
        """\
The CFO, the chief accountant and the CEO see every report. Department heads see only their own.""",
    ),
    "travel": (
        "Xizmat safari xarajatlari",
        """\
Kunlik xarajat: O'zbekiston bo'ylab 250 ming so'm, chet elda 60 AQSH dollari.
Mehmonxona va chipta xarajatlari hujjat asosida qoplanadi.""",
    ),
    "receivables": (
        "Дебиторская задолженность на 30 сентября 2026",
        """\
Всего клиенты должны: 2 240 млн сум.
Просрочено более 30 дней: 310 млн сум.
Самый крупный должник: ООО «Пример Трейд», 540 млн сум.""",
    ),
    "payables": (
        "Supplier invoices outstanding, 30 September 2026",
        """\
Total owed to suppliers: 1,120 mln UZS.
Due within 7 days: 260 mln UZS.
Largest creditor: Sample Logistics, 330 mln UZS.""",
    ),
    "loans": (
        "Кредиты и займы",
        """\
Кредитная линия банка: 3 000 млн сум, ставка 22% годовых, погашение до марта 2028 года.
Использовано: 1 800 млн сум. Проценты платятся 25-го числа каждого месяца.""",
    ),
    "vat": (
        "QQS hisobotini topshirish",
        """\
Qo'shilgan qiymat solig'i stavkasi: 12%.
Hisobot keyingi oyning 20-sanasigacha topshiriladi va soliq shu kuni to'lanadi.""",
    ),
    "payroll": (
        "Выплата зарплаты",
        """\
Аванс перечисляется 15-го числа, остаток 30-го.
Если дата выпадает на выходной, деньги приходят в последний рабочий день перед ним.""",
    ),
    "depreciation": (
        "Depreciation policy",
        """\
Computers and phones are written off over 3 years, vehicles over 5, buildings over 20.
The straight-line method is used.""",
    ),
    "fx": (
        "Valyuta to'lovlari",
        """\
Chet eldagi yetkazib beruvchilarga to'lov kuni Markaziy bank kursi qo'llanadi.
Dollar sotib olish uchun ariza to'lovdan 3 ish kuni oldin beriladi.""",
    ),
    "inventory": (
        "Запасы на складе, сентябрь 2026",
        """\
Сырьё: 620 млн сум. Готовая продукция: 870 млн сум.
Товары без движения больше 90 дней: 95 млн сум.""",
    ),
    "contracts": (
        "Signing contracts",
        """\
Every contract goes through the lawyer first.
The CFO signs contracts of up to 500 mln UZS, the CEO signs anything above that.""",
    ),
    "advance": (
        "Hisobdor shaxslarning avans hisoboti",
        """\
Naqd olgan xodim 5 ish kuni ichida cheklar bilan hisobot beradi.
Ishlatilmagan pul kassaga qaytariladi.""",
    ),
    "banks": (
        "Bank accounts",
        """\
The main account is for suppliers and taxes. The second account is for payroll only.
A US dollar account is used for imports.""",
    ),
    "audit": (
        "Внешний аудит",
        """\
Аудитор приезжает в феврале, заключение готово к 31 марта.
Документы для проверки собирает главный бухгалтер.""",
    ),
    "margins": (
        "Rentabellik ko'rsatkichlari, 2026-yil III chorak",
        """\
Yalpi marja: 42,9%.
Operatsion marja: 16,2%.
Sof marja: 13,3%.""",
    ),
    "forecast": (
        "Cash forecast, Q4 2026",
        """\
October closing balance: 1,290 mln UZS.
November closing balance: 1,180 mln UZS.
December closing balance: 1,450 mln UZS. Lowest point: the week of 16 November.""",
    ),
    "discounts": (
        "Скидки и отсрочка для клиентов",
        """\
Постоянный клиент получает скидку 5%, при предоплате 8%.
Отсрочка платежа: до 30 дней, больше только с согласия финансового директора.""",
    ),
    "password": (
        "Access to the finance system",
        """\
To reset a forgotten password, press "Forgot password" and follow the link in the email.
New employees get access after their manager writes to IT.""",
    ),
    "leave": (
        "Меҳнат таътили тартиби",
        """\
Йиллик таътил: 21 иш куни. Ариза камида 14 кун олдин берилади.
Таътил пули таътил бошланишидан 3 кун олдин тўланади.""",
    ),
    "cashDesk": (
        "Касса интизоми",
        """\
Кассадаги нақд пул чегараси: 15 млн сўм. Ортиқча пул шу куннинг ўзида банкка топширилади.
Касса ҳар жума куни саналади.""",
    ),
    "insurance": (
        "Страхование имущества",
        """\
Склад и оборудование застрахованы на 5 000 млн сум. Полис действует до 1 июля 2027 года.
О повреждении сообщите страховой компании в течение 24 часов.""",
    ),
    "dividends": (
        "Dividend policy",
        """\
Shareholders receive 30% of net profit once a year, after the annual meeting in April.""",
    ),
    "rent": (
        "Ofis ijarasi",
        """\
Oylik ijara haqi: 48 mln so'm, har oyning 5-sanasigacha to'lanadi.
Shartnoma 2027-yil 31-dekabrda tugaydi.""",
    ),
    "profitTax": (
        "Налог на прибыль",
        """\
Ставка: 15%. Авансовые платежи вносятся ежеквартально до 23-го числа.
Годовая декларация подаётся до 1 марта.""",
    ),
    "procurement": (
        "Choosing a supplier",
        """\
For a purchase above 50 mln UZS, collect at least three offers.
The purchasing committee meets on Tuesdays and picks the winner.""",
    ),
    "investments": (
        "Investitsiya loyihalari",
        """\
Yangi ombor qurilishi: 6 200 mln so'm, 45% bajarilgan, 2027-yil mayda tugaydi.
Ishlab chiqarish liniyasi: 3 400 mln so'm, o'zini 4 yilda qoplaydi.""",
    ),
    "refunds": (
        "Возврат денег клиенту",
        """\
Клиент пишет заявление, менеджер прикладывает чек. Деньги возвращаются в течение 10 дней
на ту же карту, с которой была оплата.""",
    ),
    "cards": (
        "Corporate cards",
        """\
The monthly limit is 20 mln UZS. Upload every receipt within 3 days.
Cash withdrawals and personal purchases are not allowed.""",
    ),
    "budgetChange": (
        "Budjetga o'zgartirish kiritish",
        """\
Bo'lim rahbari sababini yozib, moliya bo'limiga ariza yuboradi.
Moddalar o'rtasida 10% gacha ko'chirish mumkin, undan ko'pi uchun moliya direktori roziligi kerak.""",
    ),
    "collection": (
        "Работа с просроченной задолженностью",
        """\
Через 5 дней просрочки менеджер звонит клиенту, через 15 дней отправляет письмо.
Через 60 дней дело передаётся юристу.""",
    ),
    "salesSep": (
        "Савдо бўлими натижалари, 2026 йил сентябрь",
        """\
Сотув: 1 720 млн сўм, режанинг 104 фоизи.
Янги мижозлар: 38 та. Энг яхши ҳудуд: Самарқанд.""",
    ),
    "contacts": (
        "Finance team",
        """\
Payments: extension 101. Payroll: extension 102. Taxes: extension 103.
The team answers from 9:00 to 18:00, Monday to Friday.""",
    ),
}

# The kind of question, the question, and the document that answers it.
QUESTIONS: list[tuple[str, str, str]] = [
    ("same words", "III chorakda sof foyda qancha?", "pnlQ3"),
    ("same words", "II chorakda tushum qancha bo'ldi", "pnlQ2"),
    ("same words", "остаток на конец месяца в августе 2026", "cashAug"),
    ("same words", "поступления от клиентов за сентябрь", "cashSep"),
    ("same words", "marketing budget by department", "budgetDept"),
    ("same words", "100 mln so'mdan yuqori to'lovni kim tasdiqlaydi", "payApproval"),
    ("same words", "какая ставка по кредитной линии", "loans"),
    ("same words", "QQS hisoboti qachon topshiriladi", "vat"),
    ("same words", "who signs contracts above 500 mln", "contracts"),
    ("same words", "сколько дней занимает возврат денег", "refunds"),
    ("same words", "corporate card monthly limit", "cards"),
    ("same words", "ofis ijara haqi qancha", "rent"),
    ("same words", "до какого числа действует полис страхования", "insurance"),
    ("same words", "yangi ombor qurilishi necha foiz bajarilgan", "investments"),
    ("same words", "when does the purchasing committee meet", "procurement"),
    ("same words", "скидка постоянному клиенту", "discounts"),
    ("other words", "how much money is left in marketing", "budgetDept"),
    ("other words", "сколько у нас было денег на счетах в конце сентября", "cashSep"),
    ("other words", "biz uchinchi chorakda qancha daromad oldik", "pnlQ3"),
    ("other words", "сколько нам не заплатили покупатели", "receivables"),
    ("other words", "how much do we still have to pay our vendors", "payables"),
    ("other words", "когда мне придут деньги за работу", "payroll"),
    ("other words", "how long do we use a laptop before replacing its value", "depreciation"),
    ("other words", "I can't log in", "password"),
    ("other words", "sheriklarga xorijga pul o'tkazish", "fx"),
    ("other words", "что делать, если клиент долго не платит", "collection"),
    ("other words", "how much profit goes to the owners", "dividends"),
    ("other words", "ish safarida bir kunga qancha pul beriladi", "travel"),
    ("other words", "когда приезжают проверяющие", "audit"),
    ("other words", "what phone number do I call about my salary", "contacts"),
    ("other words", "сколько лежит непроданного товара", "inventory"),
    ("other words", "will we run short of money in November", "forecast"),
    ("other language", "какая чистая прибыль за третий квартал", "pnlQ3"),
    ("other language", "net profit in the second quarter", "pnlQ2"),
    ("other language", "sentabr oxirida pul qoldig'i qancha edi", "cashSep"),
    ("other language", "cash balance at the end of August", "cashAug"),
    ("other language", "бюджет отдела маркетинга", "budgetDept"),
    ("other language", "IT bo'limi budjetining necha foizi ishlatilgan", "budgetDept"),
    ("other language", "кто утверждает платежи", "payApproval"),
    ("other language", "who approves large payments", "payApproval"),
    ("other language", "oyni qanday yopish kerak", "monthClose"),
    ("other language", "how do I close the month", "monthClose"),
    ("other language", "hisobotlarni kim ko'ra oladi", "reportAccess"),
    ("other language", "кто видит отчёты", "reportAccess"),
    ("other language", "суточные в командировке за границей", "travel"),
    ("other language", "daily allowance for a business trip", "travel"),
    ("other language", "mijozlar bizga qancha qarzdor", "receivables"),
    ("other language", "what do customers owe us", "receivables"),
    ("other language", "сколько мы должны поставщикам", "payables"),
    ("other language", "yetkazib beruvchilarga qarzimiz qancha", "payables"),
    ("other language", "bank kreditining foiz stavkasi", "loans"),
    ("other language", "interest rate on our bank loan", "loans"),
    ("other language", "когда сдавать отчёт по НДС", "vat"),
    ("other language", "VAT return deadline", "vat"),
    ("other language", "oylik qachon beriladi", "payroll"),
    ("other language", "when are salaries paid", "payroll"),
    ("other language", "за сколько лет списываются автомобили", "depreciation"),
    ("other language", "kompyuterlar necha yilda amortizatsiya qilinadi", "depreciation"),
    ("other language", "как купить доллары для оплаты импорта", "fx"),
    ("other language", "omborda qancha tayyor mahsulot bor", "inventory"),
    ("other language", "кто подписывает договоры", "contracts"),
    ("other language", "shartnomani kim imzolaydi", "contracts"),
    ("other language", "как отчитаться за наличные, полученные под отчёт", "advance"),
    ("other language", "gross margin in Q3", "margins"),
    ("other language", "какая рентабельность в третьем квартале", "margins"),
    ("other language", "прогноз денег на декабрь", "forecast"),
    ("other language", "doimiy mijozga chegirma bormi", "discounts"),
    ("other language", "parolni unutdim", "password"),
    ("other language", "забыл пароль", "password"),
    ("other language", "сколько дней отпуска положено", "leave"),
    ("other language", "how many days of annual leave do I get", "leave"),
    ("other language", "cash limit in the cash desk", "cashDesk"),
    ("other language", "mulk sug'urtasi qachon tugaydi", "insurance"),
    ("other language", "сколько процентов прибыли идёт на дивиденды", "dividends"),
    ("other language", "сколько стоит аренда офиса", "rent"),
    ("other language", "when does the office lease end", "rent"),
    ("other language", "foyda solig'i stavkasi", "profitTax"),
    ("other language", "corporate income tax rate", "profitTax"),
    ("other language", "сколько предложений нужно для закупки", "procurement"),
    ("other language", "когда достроят склад", "investments"),
    ("other language", "mijozga pulni qaytarish", "refunds"),
    ("other language", "можно ли снимать наличные с корпоративной карты", "cards"),
    ("other language", "как изменить бюджет", "budgetChange"),
    ("other language", "can I move money between budget lines", "budgetChange"),
    ("other language", "2027 yil budjeti qachon tasdiqlanadi", "budgetPlan"),
    ("other language", "сроки подготовки бюджета на следующий год", "budgetPlan"),
    ("other language", "how many new customers did sales bring in September", "salesSep"),
    ("other language", "отдел продаж выполнил план в сентябре?", "salesSep"),
    ("Uzbek Cyrillic", "учинчи чоракда соф фойда қанча", "pnlQ3"),
    ("Uzbek Cyrillic", "тўловни ким тасдиқлайди", "payApproval"),
    ("Uzbek Cyrillic", "ҚҚС ҳисоботи қачон топширилади", "vat"),
    ("Uzbek Cyrillic", "офис ижараси қанча", "rent"),
    ("Uzbek Cyrillic", "хизмат сафари харажатлари", "travel"),
    ("Uzbek Cyrillic", "бюджетга ўзгартириш киритиш", "budgetChange"),
    ("Uzbek Cyrillic", "савдо бўлими сентябрда қанча сотди", "salesSep"),
    ("Uzbek Cyrillic", "мижозлар қарзи қанча", "receivables"),
    ("Uzbek Cyrillic", "ойлик маош қачон тўланади", "payroll"),
    ("Uzbek Cyrillic", "паролни унутдим", "password"),
    ("Uzbek Cyrillic", "yillik ta'til necha kun", "leave"),
    ("Uzbek Cyrillic", "kassada qancha naqd pul saqlash mumkin", "cashDesk"),
]
