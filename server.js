const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");
const { Pool } = require("pg");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true } });
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));
const PORT = process.env.PORT || 3000;
const rooms = new Map();
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const START_BALANCE = 1_000_000;
const ROUND_SECONDS = 60 * 60;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const ADMIN_IDS = new Set((process.env.STORE_ADMIN_IDS || "").split(",").map(x => x.trim()).filter(Boolean));
const pool = process.env.DATABASE_URL ? new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "disable" ? false : { rejectUnauthorized: false },
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
}) : null;

let schemaReady = false;
async function ensureSchema() {
  if (!pool) throw new Error("Не настроена база данных DATABASE_URL.");
  if (schemaReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS store_players (
      telegram_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL DEFAULT 'Игрок',
      username TEXT,
      points BIGINT NOT NULL DEFAULT 0 CHECK (points >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS store_gifts (
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      emoji TEXT NOT NULL DEFAULT '🎁',
      price_points BIGINT NOT NULL CHECK (price_points > 0),
      real_price_rub NUMERIC(10,2),
      stock INTEGER,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (stock IS NULL OR stock >= 0)
    );
    CREATE TABLE IF NOT EXISTS store_orders (
      id BIGSERIAL PRIMARY KEY,
      telegram_id TEXT NOT NULL REFERENCES store_players(telegram_id),
      gift_id BIGINT NOT NULL REFERENCES store_gifts(id),
      gift_name TEXT NOT NULL,
      gift_emoji TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      points_spent BIGINT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','delivered','rejected')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS store_ledger (
      id BIGSERIAL PRIMARY KEY,
      telegram_id TEXT NOT NULL REFERENCES store_players(telegram_id),
      event_type TEXT NOT NULL,
      points_delta BIGINT NOT NULL,
      description TEXT NOT NULL,
      order_id BIGINT REFERENCES store_orders(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS game_rewards (
      id BIGSERIAL PRIMARY KEY,
      run_id TEXT NOT NULL,
      telegram_id TEXT NOT NULL REFERENCES store_players(telegram_id),
      points_delta BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (run_id, telegram_id)
    );
    CREATE INDEX IF NOT EXISTS store_orders_player_idx ON store_orders(telegram_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS store_ledger_player_idx ON store_ledger(telegram_id, created_at DESC);
  `);
  schemaReady = true;
}

function verifyTelegramInitData(initData) {
  if (!BOT_TOKEN) throw new Error("На сервере не задан TELEGRAM_BOT_TOKEN.");
  if (!initData || typeof initData !== "string") throw new Error("Открой магазин через Telegram-бота.");
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) throw new Error("Telegram не передал данные авторизации. Закрой и заново открой Mini App.");
  const dataCheckString = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const expected = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new Error("Не удалось подтвердить аккаунт Telegram. Перезапусти приложение.");
  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Math.abs(Date.now() / 1000 - authDate) > 24 * 60 * 60) throw new Error("Сессия Telegram устарела. Закрой и открой приложение снова.");
  let user;
  try { user = JSON.parse(params.get("user") || "{}"); } catch { throw new Error("Некорректные данные пользователя Telegram."); }
  if (!user.id) throw new Error("Не удалось определить Telegram-пользователя.");
  return { id: String(user.id), name: [user.first_name, user.last_name].filter(Boolean).join(" ").slice(0, 60) || "Игрок", username: user.username || null };
}
function authFromRequest(req) { return verifyTelegramInitData(req.body?.initData || req.headers["x-telegram-init-data"] || ""); }
function requireStoreAuth(req, res, next) {
  try {
    req.tgUser = authFromRequest(req);
    next();
  } catch (error) {
    res.status(401).json({ error: error.message });
  }
}
function requireAdmin(req, res, next) {
  if (!ADMIN_IDS.has(req.tgUser.id)) return res.status(403).json({ error: "Управление магазином доступно только администратору." });
  next();
}
async function upsertStorePlayer(user, displayName) {
  await ensureSchema();
  const label = String(displayName || user.name || "Игрок").trim().slice(0, 60) || "Игрок";
  const result = await pool.query(
    `INSERT INTO store_players (telegram_id, display_name, username)
     VALUES ($1,$2,$3)
     ON CONFLICT (telegram_id) DO UPDATE SET display_name=EXCLUDED.display_name, username=EXCLUDED.username, updated_at=NOW()
     RETURNING telegram_id, display_name, username, points`,
    [user.id, label, user.username]
  );
  return result.rows[0];
}
function isAdminId(id) { return !!id && ADMIN_IDS.has(String(id)); }
function money(n) { return new Intl.NumberFormat("ru-RU").format(n) + " ₽"; }
function points(n) { return new Intl.NumberFormat("ru-RU").format(Number(n || 0)); }
function code() {
  let out = "";
  for (let i = 0; i < 5; i++) out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return out;
}
function makeId() { return crypto.randomBytes(8).toString("hex"); }
function safeRoom(room) {
  const card = room.currentCard ? {
    id: room.currentCard.id,
    type: room.currentCard.type,
    mode: room.currentCard.mode,
    title: room.currentCard.title,
    text: room.currentCard.text,
    reward: room.currentCard.reward,
    seconds: room.currentCard.seconds,
    choices: room.currentCard.choices || [],
    status: room.cardState?.status || "answering",
    submittedPlayerIds: Object.keys(room.cardState?.responses || {}),
    result: room.cardState?.status === "resolved" ? room.cardState.result : null,
    ...(room.cardState?.status === "resolved" && Number.isInteger(room.currentCard.correctIndex)
      ? { correctIndex: room.currentCard.correctIndex } : {})
  } : null;
  return {
    code: room.code, hostId: room.hostId, status: room.status,
    round: room.players.length ? Math.min(4, Math.floor((room.turnCount || 0) / room.players.length) + 1) : 1,
    roundsTotal: 4, turnCount: room.turnCount || 0, turnsTotal: room.players.length * 4,
    turnIndex: room.turnIndex, currentCard: card, deadline: room.deadline,
    startedAt: room.startedAt, endsAt: room.endsAt,
    players: room.players.map(p => ({
      id: p.id, name: p.name, avatar: p.avatar, balance: p.balance, connected: p.connected,
      ready: p.ready, isHost: p.id === room.hostId
    })), settings: room.settings,
    usedCardIds: room.usedCardIds.length
  };
}
function emitRoom(room) { io.to(room.code).emit("room:update", safeRoom(room)); }
function getRoom(socket) { return socket.data.roomCode ? rooms.get(socket.data.roomCode) : null; }
function isHost(socket, room) { return room && room.hostId === socket.data.playerId; }
function cleanName(value) { return String(value || "").trim().replace(/[<>]/g, "").slice(0, 20); }

const cards = [
  // «Цена вопроса»: игрок, чей ход, выбирает один из двух понятных вариантов.
  ...[
    ["Ты можешь получить деньги, но весь оставшийся вечер говорить только шёпотом.", [
      { label: "Согласиться и получить 400 000 ₽", delta: 400000 },
      { label: "Отказаться и сохранить обычный голос", delta: 0 }
    ]],
    ["За какую награду ты готов позволить друзьям выбрать тебе аватар на месяц?", [
      { label: "Согласиться за 250 000 ₽", delta: 250000 },
      { label: "Пусть выбирают бесплатно — рискну", delta: 450000 }
    ]],
    ["Тебе предлагают награду за исполнение случайного танца прямо сейчас.", [
      { label: "Танцевать 15 секунд и получить 500 000 ₽", delta: 500000 },
      { label: "Отказаться, но получить утешительные 50 000 ₽", delta: 50000 }
    ]],
    ["Ты можешь заработать, если до следующего хода будешь обращаться ко всем «Ваше Величество».", [
      { label: "Согласиться и забрать 350 000 ₽", delta: 350000 },
      { label: "Не согласиться и получить 100 000 ₽ за честность", delta: 100000 }
    ]],
    ["Тебе предлагают деньги за то, чтобы придумать себе торжественный титул и представляться им весь раунд.", [
      { label: "Принять титул и получить 300 000 ₽", delta: 300000 },
      { label: "Отказаться от титула и получить 150 000 ₽", delta: 150000 }
    ]],
    ["Ты можешь получить большую награду, если позволишь компании придумать тебе смешное прозвище до конца игры.", [
      { label: "Согласиться за 600 000 ₽", delta: 600000 },
      { label: "Отказаться и получить 100 000 ₽", delta: 100000 }
    ]],
    ["За деньги ты должен произнести следующий тост голосом мультяшного злодея.", [
      { label: "Сделать это и получить 400 000 ₽", delta: 400000 },
      { label: "Сказать обычный тост и получить 100 000 ₽", delta: 100000 }
    ]],
    ["Ты можешь выиграть больше, если позволишь друзьям выбрать песню для твоего 10-секундного танца.", [
      { label: "Рискнуть ради 700 000 ₽", delta: 700000 },
      { label: "Выбрать спокойный вариант и получить 200 000 ₽", delta: 200000 }
    ]],
    ["Тебе платят за то, чтобы следующие два хода отвечать на вопросы только фразой «это часть плана».", [
      { label: "Согласиться и получить 500 000 ₽", delta: 500000 },
      { label: "Отказаться и получить 0 ₽", delta: 0 }
    ]],
    ["Ты можешь забрать награду, если в течение минуты будешь рекламировать любой предмет рядом с собой.", [
      { label: "Сыграть рекламщика и получить 450 000 ₽", delta: 450000 },
      { label: "Пропустить и получить 100 000 ₽", delta: 100000 }
    ]]
  ].map((x, i) => ({ id:`price-${i}`, type:"price", mode:"solo", title:"Цена вопроса", text:x[0], choices:x[1], reward:"Выбери один вариант", seconds:25 })),

  // «Испытай себя»: короткие вопросы с проверяемым ответом. Каждый отвечает сам.
  ...[
    ["Что тяжелее: килограмм ваты или килограмм железа?", ["Вата", "Железо", "Одинаково", "Зависит от объёма"], 2],
    ["Сколько месяцев в году содержат хотя бы 28 дней?", ["1", "2", "6", "12"], 3],
    ["Как называется фигура с тремя сторонами?", ["Квадрат", "Треугольник", "Ромб", "Трапеция"], 1],
    ["Какой цвет получится, если смешать синий и жёлтый?", ["Оранжевый", "Фиолетовый", "Зелёный", "Розовый"], 2],
    ["Сколько будет 7 × 8?", ["54", "56", "64", "48"], 1],
    ["Какая планета крупнейшая в Солнечной системе?", ["Земля", "Марс", "Юпитер", "Венера"], 2],
    ["Что растёт на дубе?", ["Шишки", "Жёлуди", "Каштаны", "Кокосы"], 1],
    ["Если ты обогнал человека, который был на втором месте, каким стал?", ["Первым", "Вторым", "Третьим", "Последним"], 1],
    ["Сколько минут в двух с половиной часах?", ["120", "130", "150", "180"], 2],
    ["Как называется боязнь замкнутых пространств?", ["Акрофобия", "Клаустрофобия", "Арахнофобия", "Агорафобия"], 1],
    ["Какое животное обычно называют кораблём пустыни?", ["Слон", "Верблюд", "Лошадь", "Лама"], 1],
    ["Какой месяц идёт сразу после сентября?", ["Август", "Октябрь", "Ноябрь", "Декабрь"], 1],
    ["Сколько граней у обычного куба?", ["4", "6", "8", "12"], 1],
    ["Какая птица не умеет летать?", ["Ласточка", "Пингвин", "Орёл", "Синица"], 1],
    ["Что появляется на воде при температуре ниже нуля?", ["Песок", "Лёд", "Пар", "Соль"], 1],
    ["Какое число будет следующим: 2, 4, 8, 16, ...?", ["18", "24", "30", "32"], 3],
    ["Сколько секунд в одной минуте?", ["30", "60", "90", "100"], 1],
    ["Какой из этих предметов нужен, чтобы измерить температуру?", ["Барометр", "Термометр", "Компас", "Секундомер"], 1]
  ].map((x, i) => ({ id:`quiz-${i}`, type:"skill", mode:"quiz", title:"Испытай себя", text:x[0], choices:x[1].map((label,index)=>({label,index})), correctIndex:x[2], reward:250000, seconds:22 })),
  ...[
    ["Изобрази человека, который впервые увидел снег. Без слов.", 30],
    ["За 20 секунд продай компании обычную мандаринку как люксовый товар.", 25],
    ["Станцуй 15 секунд так, будто ты на главной сцене концерта.", 25],
    ["Изобрази одного из игроков, не называя его имени. Остальные должны узнать.", 30],
    ["Произнеси тост, использовав слова «огурец», «олигарх» и «снегурочка».", 30],
    ["Покажи без слов, как ты собираешься на важную встречу за одну минуту до выхода.", 25],
    ["Сыграй ведущего прогноза погоды для планеты Марс.", 25],
    ["Придумай рэп из двух строк про эту компанию и прочитай его с серьёзным лицом.", 30]
  ].map((x,i)=>({ id:`action-${i}`, type:"skill", mode:"challenge", title:"Испытай себя · баттл", text:x[0], choices:[{label:"Засчитать выполнение",index:0},{label:"Не засчитывать",index:1}], reward:500000, seconds:x[1] })),

  // «Кто из нас?»: все тайно голосуют; сервер считает большинство.
  ...[
    "Кто из нас первым станет миллионером?",
    "Кто вероятнее всего случайно отправит сообщение не в тот чат?",
    "Кто дольше всех продержится без телефона?",
    "Кто способен спонтанно купить билет и уехать в другой город?",
    "Кто первым откроет собственный бизнес?",
    "Кто чаще всех говорит «я уже выхожу», ещё не начав собираться?",
    "Кто лучше всех выкрутится из неловкой ситуации?",
    "Кто мог бы стать звездой реалити-шоу?",
    "Кто первым уснёт на вечеринке?",
    "Кто с наибольшей вероятностью станет известным блогером?",
    "Кто лучше всех хранит секреты?",
    "Кто скорее всего забудет, зачем зашёл в комнату?",
    "Кто убедительнее всех смог бы продать снег зимой?",
    "Кто первым согласится на спонтанное приключение?",
    "Кто из нас самый вероятный победитель в интеллектуальном шоу?",
    "Кто способен рассмешить компанию даже в самый неподходящий момент?",
    "Кто дольше всех будет выбирать, что заказать?",
    "Кто скорее всего заведёт необычное домашнее животное?",
    "Кто мог бы стать президентом этой компании друзей?",
    "Кто первым предложит сыграть ещё одну партию?"
  ].map((x, i) => ({ id:`who-${i}`, type:"who", mode:"vote", title:"Кто из нас?", text:x, reward:"Голосуйте за одного игрока", seconds:25 })),

  // «Новогодний хаос»: каждый выбирает конверт. Некоторые варианты рискованные.
  ...[
    { text:"Дед Мороз перепутал мешки. Какой конверт ты открываешь?", choices:[{label:"Зелёный: гарантированные +200 000 ₽",delta:200000},{label:"Красный: шанс 50/50 получить +600 000 ₽ или −100 000 ₽",chance:0.5,successDelta:600000,failDelta:-100000}] },
    { text:"На столе две кнопки. Какую нажмёшь?", choices:[{label:"Спокойная кнопка: +150 000 ₽",delta:150000},{label:"Праздничная кнопка: шанс 30% получить +1 000 000 ₽, иначе 0 ₽",chance:0.3,successDelta:1000000,failDelta:0}] },
    { text:"Выбери подарок-сюрприз.", choices:[{label:"Маленькая коробка: +250 000 ₽",delta:250000},{label:"Огромная коробка: шанс 50/50 на +700 000 ₽ или −150 000 ₽",chance:0.5,successDelta:700000,failDelta:-150000}] },
    { text:"Новогодняя удача на твоей стороне. Как сыграешь?", choices:[{label:"Не рисковать: +300 000 ₽",delta:300000},{label:"Ва-банк: шанс 25% получить +1 200 000 ₽, иначе −100 000 ₽",chance:0.25,successDelta:1200000,failDelta:-100000}] },
    { text:"Выбери билет новогодней лотереи.", choices:[{label:"Билет без сюрпризов: +100 000 ₽",delta:100000},{label:"Счастливый билет: шанс 60% получить +400 000 ₽, иначе 0 ₽",chance:0.6,successDelta:400000,failDelta:0}] }
  ].map((x, i) => ({ id:`chaos-${i}`, type:"chaos", mode:"groupChoice", title:"Новогодний хаос", text:x.text, choices:x.choices, reward:"Каждый выбирает свой вариант", seconds:25 }))
];

function drawCard(room) {
  let available = cards.filter(c => !room.usedCardIds.includes(c.id));
  if (!available.length) { room.usedCardIds = []; available = cards.slice(); }
  const card = available[Math.floor(Math.random() * available.length)];
  room.usedCardIds.push(card.id);
  return JSON.parse(JSON.stringify(card));
}
function currentPlayer(room) { return room.players[room.turnIndex % room.players.length]; }
function isHost(socket, room) { return room && room.hostId === socket.data.playerId; }
function requireHost(socket, room) {
  if (!room || !isHost(socket, room)) { socket.emit("app:error", "Это действие доступно только ведущему."); return false; }
  return true;
}
function clearRoomTimers(room) {
  if (room.cardTimer) clearTimeout(room.cardTimer);
  if (room.advanceTimer) clearTimeout(room.advanceTimer);
  if (room.gameTimer) clearTimeout(room.gameTimer);
  room.cardTimer = room.advanceTimer = room.gameTimer = null;
}
function beginCard(room) {
  if (room.status !== "playing") return;
  room.currentCard = drawCard(room);
  room.cardState = { status:"answering", responses:{}, result:null };
  room.deadline = Date.now() + (room.currentCard.seconds || 25) * 1000;
  if (room.cardTimer) clearTimeout(room.cardTimer);
  room.cardTimer = setTimeout(() => resolveCard(room, "timeout"), (room.currentCard.seconds || 25) * 1000);
  emitRoom(room);
}
function applyChoice(choice) {
  if (Number.isFinite(choice.delta)) return { delta: choice.delta, outcome: choice.label };
  const success = Math.random() < Number(choice.chance || 0);
  const delta = success ? Number(choice.successDelta || 0) : Number(choice.failDelta || 0);
  return { delta, outcome: success ? "Удача!" : "Не повезло." };
}
function resolveCard(room, reason="complete") {
  if (room.status !== "playing" || !room.currentCard || room.cardState?.status === "resolved") return;
  if (room.cardTimer) clearTimeout(room.cardTimer);
  room.cardTimer = null;
  const card = room.currentCard;
  const responses = room.cardState?.responses || {};
  const entries = [];
  const findPlayer = id => room.players.find(p => p.id === id);
  if (card.mode === "solo") {
    const player = currentPlayer(room);
    const raw = responses[player?.id];
    if (player && raw !== undefined) {
      const choice = card.choices[Number(raw)];
      if (choice) {
        const applied = applyChoice(choice);
        player.balance = Math.max(0, player.balance + applied.delta);
        entries.push({ playerId:player.id, name:player.name, avatar:player.avatar, selection:choice.label, delta:applied.delta, outcome:applied.outcome });
      }
    }
    room.cardState.result = { headline: entries.length ? `${entries[0].name} сделал(а) выбор` : `${player?.name || "Игрок"} не успел(а) выбрать`, entries };
  } else if (card.mode === "quiz") {
    for (const player of room.players) {
      const raw = responses[player.id];
      if (raw === undefined) { entries.push({ playerId:player.id,name:player.name,avatar:player.avatar,selection:"Не ответил",correct:false,delta:0 }); continue; }
      const selected = Number(raw);
      const correct = selected === card.correctIndex;
      const delta = correct ? Number(card.reward || 250000) : 0;
      player.balance += delta;
      entries.push({ playerId:player.id,name:player.name,avatar:player.avatar,selection:card.choices[selected]?.label || "Ответ",correct,delta });
    }
    room.cardState.result = { headline:`Правильный ответ: ${card.choices[card.correctIndex]?.label || "—"}`, entries };
  } else if (card.mode === "challenge") {
    const performer=currentPlayer(room);
    const yes=Object.values(responses).filter(value=>Number(value)===0).length;
    const no=Object.values(responses).filter(value=>Number(value)===1).length;
    const passed=yes>no;
    const delta=passed?Number(card.reward||500000):0;
    if(performer) {
      performer.balance+=delta;
      entries.push({playerId:performer.id,name:performer.name,avatar:performer.avatar,role:passed?"Компания засчитала задание":"Компания не засчитала задание",delta});
    }
    room.cardState.result={headline:passed?`${performer?.name||"Игрок"} справился(ась)!`:`Задание не засчитано большинством голосов`,entries,voteList:[{name:"Засчитано",count:yes},{name:"Не засчитано",count:no}]};
  } else if (card.mode === "vote") {
    const counts = {};
    for (const [voterId, targetId] of Object.entries(responses)) {
      if (!findPlayer(voterId) || !findPlayer(targetId) || voterId === targetId) continue;
      counts[targetId] = (counts[targetId] || 0) + 1;
    }
    const maxVotes = Math.max(0, ...Object.values(counts));
    const winners = maxVotes ? Object.keys(counts).filter(id => counts[id] === maxVotes) : [];
    const targetReward = winners.length === 1 ? 300000 : winners.length > 1 ? 150000 : 0;
    const voterReward = winners.length === 1 ? 100000 : winners.length > 1 ? 50000 : 0;
    for (const targetId of winners) {
      const target = findPlayer(targetId);
      if (target) { target.balance += targetReward; entries.push({ playerId:target.id,name:target.name,avatar:target.avatar,role:"Получил больше всего голосов",delta:targetReward }); }
    }
    for (const [voterId, targetId] of Object.entries(responses)) {
      const voter = findPlayer(voterId);
      if (!voter || !winners.includes(targetId)) continue;
      voter.balance += voterReward;
      entries.push({ playerId:voter.id,name:voter.name,avatar:voter.avatar,role:`Угадал(а) самый популярный выбор: ${findPlayer(targetId)?.name || "игрок"}`,delta:voterReward });
    }
    const voteList = Object.entries(counts).map(([id,count])=>({name:findPlayer(id)?.name || "Игрок",avatar:findPlayer(id)?.avatar || "🎄",count})).sort((a,b)=>b.count-a.count);
    room.cardState.result = { headline: winners.length ? (winners.length===1 ? `${findPlayer(winners[0])?.name} набрал(а) больше всего голосов` : "Ничья! Несколько игроков разделили первое место") : "Голосов не хватило, никто не получил награду", entries, voteList, winners };
  } else if (card.mode === "groupChoice") {
    for (const player of room.players) {
      const raw = responses[player.id];
      if (raw === undefined) { entries.push({ playerId:player.id,name:player.name,avatar:player.avatar,selection:"Не выбрал",delta:0 }); continue; }
      const choice = card.choices[Number(raw)];
      if (!choice) continue;
      const applied = applyChoice(choice);
      player.balance = Math.max(0, player.balance + applied.delta);
      entries.push({ playerId:player.id,name:player.name,avatar:player.avatar,selection:choice.label,delta:applied.delta,outcome:applied.outcome });
    }
    room.cardState.result = { headline:"Новогодний хаос разрешён!", entries };
  }
  room.cardState.status = "resolved";
  room.deadline = null;
  emitRoom(room);
  room.advanceTimer = setTimeout(() => advanceTurn(room), 7000);
}
function advanceTurn(room) {
  if (room.status !== "playing") return;
  room.advanceTimer = null;
  room.turnCount = (room.turnCount || 0) + 1;
  if (room.turnCount >= room.players.length * 4) {
    finishGame(room);
    return;
  }
  room.turnIndex = room.turnCount % room.players.length;
  beginCard(room);
}
function finishGame(room) {
  if (room.status === "finished") return;
  clearRoomTimers(room);
  room.status = "finished";
  room.currentCard = null;
  room.cardState = null;
  room.deadline = null;
  emitRoom(room);
  if (!pool) {
    io.to(room.code).emit("store:reward-result", { ok:false, message:"Победитель определён. Магазин бонусных очков будет активирован после подключения базы данных." });
    return;
  }
  awardGamePoints(room).then(() => {
    io.to(room.code).emit("store:reward-result", { ok:true, message:"Бонусные очки за игру начислены в магазин подарков." });
  }).catch(error => {
    io.to(room.code).emit("store:reward-result", { ok:false, message:"Игра завершена, но бонусные очки пока не начислены: " + error.message });
  });
}
async function awardGamePoints(room) {
  if (!pool) throw new Error("База магазина ещё не подключена.");
  if (room.rewardsAwarded || !room.runId) return;
  if (!room.players.some(player => player.telegramId)) throw new Error("Игроки должны открыть Mini App через Telegram, чтобы получить накопительные очки.");
  room.rewardsAwarded = true;
  try {
    await ensureSchema();
    for (const player of room.players) {
      if (!player.telegramId) continue;
      // 1 bonus point for each 100 game-roubles earned above the starting balance.
      const bonus = Math.max(0, Math.floor((player.balance - START_BALANCE) / 100));
      if (!bonus) continue;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const inserted = await client.query(
          `INSERT INTO game_rewards (run_id, telegram_id, points_delta) VALUES ($1,$2,$3)
           ON CONFLICT (run_id, telegram_id) DO NOTHING RETURNING id`,
          [room.runId, player.telegramId, bonus]
        );
        if (inserted.rowCount) {
          await client.query("UPDATE store_players SET points=points+$2, updated_at=NOW() WHERE telegram_id=$1", [player.telegramId, bonus]);
          await client.query("INSERT INTO store_ledger (telegram_id,event_type,points_delta,description) VALUES ($1,'game_reward',$2,$3)", [player.telegramId, bonus, `Награда за игру ${room.code}`]);
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally { client.release(); }
    }
  } catch (error) {
    room.rewardsAwarded = false;
    console.error("Не удалось начислить бонусные очки:", error.message);
    throw error;
  }
}

// Store API. Telegram initData is checked on the server; no balance is trusted from the browser.
app.post("/api/store/bootstrap", requireStoreAuth, async (req, res) => {
  try {
    await ensureSchema();
    const user = await upsertStorePlayer(req.tgUser, req.tgUser.name);
    const gifts = await pool.query("SELECT id,name,description,emoji,price_points,real_price_rub,stock FROM store_gifts WHERE active=TRUE ORDER BY price_points ASC,id ASC");
    const orders = await pool.query("SELECT id,gift_name,gift_emoji,quantity,points_spent,status,created_at FROM store_orders WHERE telegram_id=$1 ORDER BY created_at DESC LIMIT 20", [req.tgUser.id]);
    res.json({ user, isAdmin: isAdminId(req.tgUser.id), gifts: gifts.rows, orders: orders.rows, conversion: "1 бонусное очко за каждые 100 игровых рублей сверх стартового баланса" });
  } catch (error) { res.status(500).json({ error: error.message }); }
});
app.post("/api/store/redeem", requireStoreAuth, async (req, res) => {
  const giftId = Number(req.body?.giftId);
  if (!Number.isSafeInteger(giftId) || giftId < 1) return res.status(400).json({ error: "Некорректный подарок." });
  let client;
  try {
    await ensureSchema();
    client = await pool.connect();
    await client.query("BEGIN");
    const giftResult = await client.query("SELECT * FROM store_gifts WHERE id=$1 AND active=TRUE FOR UPDATE", [giftId]);
    const gift = giftResult.rows[0];
    if (!gift) throw new Error("Подарок больше недоступен.");
    if (gift.stock !== null && Number(gift.stock) <= 0) throw new Error("Этот подарок закончился.");
    const debit = await client.query("UPDATE store_players SET points=points-$2,updated_at=NOW() WHERE telegram_id=$1 AND points >= $2 RETURNING points", [req.tgUser.id, gift.price_points]);
    if (!debit.rowCount) throw new Error("Не хватает бонусных очков.");
    if (gift.stock !== null) await client.query("UPDATE store_gifts SET stock=stock-1 WHERE id=$1", [giftId]);
    const order = await client.query(
      `INSERT INTO store_orders (telegram_id,gift_id,gift_name,gift_emoji,points_spent,status)
       VALUES ($1,$2,$3,$4,$5,'pending') RETURNING id,status`,
      [req.tgUser.id, gift.id, gift.name, gift.emoji, gift.price_points]
    );
    await client.query("INSERT INTO store_ledger (telegram_id,event_type,points_delta,description,order_id) VALUES ($1,'redeem',$2,$3,$4)", [req.tgUser.id, -Number(gift.price_points), `Обмен на подарок: ${gift.name}`, order.rows[0].id]);
    await client.query("COMMIT");
    res.json({ ok: true, order: order.rows[0], points: debit.rows[0].points });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ error: error.message });
  } finally { if (client) client.release(); }
});
app.post("/api/store/admin/overview", requireStoreAuth, requireAdmin, async (req, res) => {
  try {
    await ensureSchema();
    const gifts = await pool.query("SELECT * FROM store_gifts ORDER BY created_at DESC");
    const orders = await pool.query(`SELECT o.id,o.gift_name,o.gift_emoji,o.points_spent,o.status,o.created_at,p.display_name,p.telegram_id
      FROM store_orders o JOIN store_players p ON p.telegram_id=o.telegram_id ORDER BY o.created_at DESC LIMIT 100`);
    res.json({ gifts: gifts.rows, orders: orders.rows });
  } catch (error) { res.status(500).json({ error: error.message }); }
});
app.post("/api/store/admin/gifts", requireStoreAuth, requireAdmin, async (req, res) => {
  try {
    await ensureSchema();
    const name = String(req.body?.name || "").trim().slice(0,80);
    const description = String(req.body?.description || "").trim().slice(0,240);
    const emoji = String(req.body?.emoji || "🎁").trim().slice(0,8);
    const pricePoints = Number(req.body?.pricePoints);
    const realPriceRub = req.body?.realPriceRub === "" || req.body?.realPriceRub == null ? null : Number(req.body.realPriceRub);
    const stock = req.body?.stock === "" || req.body?.stock == null ? null : Number(req.body.stock);
    if (!name || !Number.isSafeInteger(pricePoints) || pricePoints < 1) return res.status(400).json({ error: "Укажи название и цену в очках (целое число больше нуля)." });
    if (realPriceRub !== null && (!Number.isFinite(realPriceRub) || realPriceRub < 0)) return res.status(400).json({ error: "Проверь реальную цену в рублях." });
    if (stock !== null && (!Number.isSafeInteger(stock) || stock < 0)) return res.status(400).json({ error: "Количество должно быть целым числом или пустым для неограниченного остатка." });
    const result = await pool.query(`INSERT INTO store_gifts (name,description,emoji,price_points,real_price_rub,stock)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [name, description, emoji, pricePoints, realPriceRub, stock]);
    res.json({ ok: true, gift: result.rows[0] });
  } catch (error) { res.status(500).json({ error: error.message }); }
});
app.patch("/api/store/admin/gifts/:id", requireStoreAuth, requireAdmin, async (req, res) => {
  try {
    await ensureSchema();
    const id = Number(req.params.id);
    const { active, stock } = req.body || {};
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Некорректный ID." });
    const result = await pool.query(`UPDATE store_gifts SET
      active=COALESCE($2,active), stock=CASE WHEN $3::boolean THEN $4::integer ELSE stock END
      WHERE id=$1 RETURNING *`, [id, typeof active === "boolean" ? active : null, Object.prototype.hasOwnProperty.call(req.body || {}, "stock"), stock === "" || stock == null ? null : Number(stock)]);
    if (!result.rowCount) return res.status(404).json({ error: "Подарок не найден." });
    res.json({ ok: true, gift: result.rows[0] });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.patch("/api/store/admin/orders/:id", requireStoreAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const nextStatus = String(req.body?.status || "");
  if (!Number.isSafeInteger(id) || id < 1 || !["approved","delivered","rejected"].includes(nextStatus)) return res.status(400).json({ error: "Некорректный статус заказа." });
  let client;
  try {
    await ensureSchema();
    client = await pool.connect();
    await client.query("BEGIN");
    const result = await client.query("SELECT * FROM store_orders WHERE id=$1 FOR UPDATE", [id]);
    const order = result.rows[0];
    if (!order) throw new Error("Заказ не найден.");
    if (order.status === "rejected" || order.status === "delivered") throw new Error("Этот заказ уже закрыт.");
    if (nextStatus === "delivered" && order.status !== "approved") throw new Error("Сначала подтверди заказ.");
    if (nextStatus === "rejected") {
      await client.query("UPDATE store_players SET points=points+$2,updated_at=NOW() WHERE telegram_id=$1", [order.telegram_id, order.points_spent]);
      await client.query("INSERT INTO store_ledger (telegram_id,event_type,points_delta,description,order_id) VALUES ($1,'refund',$2,$3,$4)", [order.telegram_id, order.points_spent, `Возврат за отменённый заказ №${id}`, id]);
      const gift = await client.query("SELECT stock FROM store_gifts WHERE id=$1 FOR UPDATE", [order.gift_id]);
      if (gift.rows[0] && gift.rows[0].stock !== null) await client.query("UPDATE store_gifts SET stock=stock+1 WHERE id=$1", [order.gift_id]);
    }
    const updated = await client.query("UPDATE store_orders SET status=$2,updated_at=NOW() WHERE id=$1 RETURNING id,status", [id, nextStatus]);
    await client.query("COMMIT");
    res.json({ ok: true, order: updated.rows[0] });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ error: error.message });
  } finally { if (client) client.release(); }
});

io.use((socket, next) => {
  const initData = socket.handshake.auth?.initData || "";
  if (!initData) { socket.data.telegramUser = null; return next(); }
  try { socket.data.telegramUser = verifyTelegramInitData(initData); next(); }
  catch (error) { next(new Error(error.message)); }
});
io.on("connection", socket => {
  socket.on("room:create", async ({name, avatar} = {}) => {
    try {
      name = cleanName(name);
      if (!name) return socket.emit("app:error", "Введите имя или псевдоним.");
      if (socket.data.telegramUser && pool) await upsertStorePlayer(socket.data.telegramUser, name);
      let roomCode; do { roomCode = code(); } while (rooms.has(roomCode));
      const playerId = makeId();
      const room = {
        code: roomCode, hostId: playerId, status:"lobby", round:0, turnIndex:0,
        currentCard:null, deadline:null, startedAt:null, endsAt:null, runId:null, rewardsAwarded:false,
        players:[{id:playerId,name,avatar:avatar || "🎅",balance:START_BALANCE,connected:true,ready:true,telegramId:socket.data.telegramUser?.id || null}],
        usedCardIds:[], turnCount:0, cardState:null, cardTimer:null, advanceTimer:null, gameTimer:null, settings:{durationMinutes:60,rounds:4}
      };
      rooms.set(roomCode, room); socket.join(roomCode);
      socket.data.roomCode = roomCode; socket.data.playerId = playerId;
      socket.emit("room:joined", {playerId, room:safeRoom(room)}); emitRoom(room);
    } catch (error) { socket.emit("app:error", "Не удалось создать комнату: " + error.message); }
  });
  socket.on("room:join", async ({code: rawCode,name,avatar} = {}) => {
    try {
      const roomCode = String(rawCode || "").trim().toUpperCase();
      const room = rooms.get(roomCode); name = cleanName(name);
      if (!room) return socket.emit("app:error", "Комната не найдена. Проверьте код или ссылку.");
      if (!name) return socket.emit("app:error", "Введите имя или псевдоним.");
      if (room.status !== "lobby") return socket.emit("app:error", "Игра уже началась — присоединиться нельзя.");
      if (room.players.length >= 8) return socket.emit("app:error", "В комнате уже максимум 8 игроков.");
      if (socket.data.telegramUser && pool) await upsertStorePlayer(socket.data.telegramUser, name);
      const playerId = makeId();
      room.players.push({id:playerId,name,avatar:avatar || "🎄",balance:START_BALANCE,connected:true,ready:true,telegramId:socket.data.telegramUser?.id || null});
      socket.join(roomCode); socket.data.roomCode=roomCode; socket.data.playerId=playerId;
      socket.emit("room:joined",{playerId,room:safeRoom(room)}); emitRoom(room);
    } catch (error) { socket.emit("app:error", "Не удалось подключиться: " + error.message); }
  });
  socket.on("room:rejoin", ({code: rawCode, playerId} = {}) => {
    const room=rooms.get(String(rawCode||"").toUpperCase());
    if (!room) return socket.emit("app:error","Комната уже закрыта или не найдена.");
    const p=room.players.find(x=>x.id===playerId);
    if (!p) return socket.emit("app:error","Игрок не найден. Попросите ведущего пригласить вас заново.");
    if (p.telegramId && socket.data.telegramUser?.id !== p.telegramId) return socket.emit("app:error","Открой игру из того же Telegram-аккаунта.");
    p.connected=true; socket.join(room.code); socket.data.roomCode=room.code; socket.data.playerId=playerId;
    socket.emit("room:joined",{playerId,room:safeRoom(room)}); emitRoom(room);
  });
  socket.on("room:start", () => {
    const room=getRoom(socket); if(!requireHost(socket,room)) return;
    if(room.players.length<2) return socket.emit("app:error","Для начала нужно минимум 2 игрока.");
    if(room.status!=="lobby") return;
    room.status="playing"; room.turnCount=0; room.turnIndex=0; room.startedAt=Date.now(); room.endsAt=Date.now()+ROUND_SECONDS*1000;
    room.runId=crypto.randomUUID(); room.rewardsAwarded=false; room.usedCardIds=[];
    beginCard(room);
    room.gameTimer=setTimeout(()=>finishGame(room), ROUND_SECONDS*1000);
  });
  socket.on("game:answer", ({value} = {}) => {
    const room=getRoom(socket);
    if(!room || room.status!=="playing" || !room.currentCard || room.cardState?.status!=="answering") return;
    const player=room.players.find(p=>p.id===socket.data.playerId);
    if(!player) return;
    const card=room.currentCard;
    if(Object.prototype.hasOwnProperty.call(room.cardState.responses,player.id)) return socket.emit("app:error","Ты уже отправил ответ на эту карточку.");
    if(card.mode==="solo" && currentPlayer(room)?.id!==player.id) return socket.emit("app:error","Сейчас выбирает другой игрок.");
    if(card.mode==="challenge" && currentPlayer(room)?.id===player.id) return socket.emit("app:error","Ты выполняешь задание — голосуют остальные игроки.");
    if(card.mode==="vote") {
      const target=room.players.find(p=>p.id===String(value));
      if(!target || target.id===player.id) return socket.emit("app:error","Выбери другого игрока.");
      room.cardState.responses[player.id]=target.id;
    } else {
      const index=Number(value);
      if(!Number.isInteger(index) || index<0 || index >= (card.choices||[]).length) return socket.emit("app:error","Выбери один из предложенных вариантов.");
      room.cardState.responses[player.id]=index;
    }
    emitRoom(room);
    const required=card.mode==="solo" ? 1 : card.mode==="challenge" ? room.players.length-1 : room.players.length;
    if(Object.keys(room.cardState.responses).length>=required) resolveCard(room,"complete");
  });
  socket.on("game:finish", () => {
    const room=getRoom(socket); if(!requireHost(socket,room)) return;
    finishGame(room);
  });
  socket.on("room:reset", () => {
    const room=getRoom(socket); if(!requireHost(socket,room)) return;
    clearRoomTimers(room);
    room.status="lobby"; room.round=0; room.turnIndex=0; room.turnCount=0; room.currentCard=null; room.cardState=null; room.deadline=null;
    room.players.forEach(p=>p.balance=START_BALANCE); room.usedCardIds=[]; room.runId=null; room.rewardsAwarded=false; emitRoom(room);
  });
  socket.on("disconnect", () => {
    const room=getRoom(socket); if(!room) return;
    const p=room.players.find(x=>x.id===socket.data.playerId); if(p) p.connected=false;
    emitRoom(room);
  });
});
app.get("/health", async (_req,res)=>{
  let database = "not_configured";
  if (pool) { try { await pool.query("SELECT 1"); database = "connected"; } catch { database = "error"; } }
  res.json({ok:true,rooms:rooms.size,database});
});
app.get("/room/:code", (req,res)=>{
  const room=rooms.get(req.params.code.toUpperCase());
  if(!room) return res.status(404).json({error:"not found"});
  res.json({code:room.code,status:room.status,players:room.players.length});
});
server.listen(PORT,()=>console.log(`Цена вопроса running on ${PORT}`));
