const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true } });
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;
const rooms = new Map();
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const START_BALANCE = 1_000_000;
const ROUND_SECONDS = 60 * 60;

function code() {
  let out = "";
  for (let i = 0; i < 5; i++) out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return out;
}
function makeId() { return crypto.randomBytes(8).toString("hex"); }
function safeRoom(room) {
  return {
    code: room.code, hostId: room.hostId, status: room.status, round: room.round,
    turnIndex: room.turnIndex, currentCard: room.currentCard, deadline: room.deadline,
    startedAt: room.startedAt, endsAt: room.endsAt, players: room.players.map(p => ({
      id: p.id, name: p.name, avatar: p.avatar, balance: p.balance, connected: p.connected,
      ready: p.ready, isHost: p.id === room.hostId
    })), settings: room.settings,
    usedCardIds: room.usedCardIds.length
  };
}
function emitRoom(room) { io.to(room.code).emit("room:update", safeRoom(room)); }
function getRoom(socket) {
  const code = socket.data.roomCode;
  return code ? rooms.get(code) : null;
}
function isHost(socket, room) { return room && room.hostId === socket.data.playerId; }
function cleanName(value) {
  return String(value || "").trim().replace(/[<>]/g, "").slice(0, 20);
}
const cards = [
  ...[
    ["Ты получаешь 500 000 ₽, но неделю носишь причёску, которую выберут друзья.","500 000 ₽"],
    ["Тебе дают 1 000 000 ₽, но показываешь компании последние 10 фото из галереи. Личные/неподходящие фото можно пропустить.","1 000 000 ₽"],
    ["Получаешь 300 000 ₽, но на месяц удаляешь короткие видео и соцсети.","300 000 ₽"],
    ["Тебе дают 2 000 000 ₽, но друзья выбирают твой образ на следующий выход.","2 000 000 ₽"],
    ["Получаешь 700 000 ₽, но неделю обращаешься ко всем исключительно на «Вы».","700 000 ₽"],
    ["Тебе дают 5 000 000 ₽, но отвечаешь на один добровольно выбранный личный вопрос от каждого игрока. Можно пропустить вопрос без объяснений.","5 000 000 ₽"],
    ["Получаешь 1 500 000 ₽, но сутки вместо обычного «да» отвечаешь коротким куплетом.","1 500 000 ₽"],
    ["Тебе дают 400 000 ₽, но друзья придумывают тебе прозвище на остаток вечера.","400 000 ₽"],
    ["Получаешь 50 000 000 ₽, но пять лет друзья выбирают тебе одежду для одного заранее согласованного выхода в месяц.","50 000 000 ₽"],
    ["Тебе предлагают 3 000 000 ₽, но месяц разговариваешь с друзьями исключительно стихами.","3 000 000 ₽"]
  ].map((x,i)=>({id:"price-"+i,type:"price",title:"Цена вопроса",text:x[0],reward:x[1],seconds:20})),
  ...[
    ["Продай обычную мандаринку так, будто она стоит миллион рублей.","500 000 ₽",35],
    ["Изобрази человека, который впервые увидел снег. Без слов.","500 000 ₽",25],
    ["Станцуй 15 секунд под песню, которую выберет ведущий.","500 000 ₽",20],
    ["Назови всех присутствующих в обратном порядке.","500 000 ₽",25],
    ["Изобрази одного из игроков так, чтобы остальные угадали. Без слов.","500 000 ₽",35],
    ["Произнеси тост со словами «ипотека», «огурец», «олигарх» и «снегурочка».","500 000 ₽",35],
    ["Продай тапок как самый дорогой гаджет 2027 года.","500 000 ₽",40],
    ["Рассмеши компанию за 20 секунд, не произнося ни слова.","500 000 ₽",25],
    ["Изобрази себя в 80 лет, рассказывающего внукам об этой вечеринке.","500 000 ₽",30],
    ["Придумай короткий рэп про компанию из двух строк.","500 000 ₽",35]
  ].map((x,i)=>({id:"skill-"+i,type:"skill",title:"Испытай себя",text:x[0],reward:x[1],seconds:x[2]})),
  ...[
    "Кто первым станет миллионером?","Кто способен потратить 100 000 рублей за один вечер?",
    "Кто вероятнее всего случайно отправит сообщение не в тот чат?","Кто первым уедет жить в другую страну?",
    "Кто лучше всех умеет скрывать эмоции?","Кто может прославиться в интернете?",
    "Кто с наибольшей вероятностью опоздает на собственную свадьбу?","Кто станет самым неожиданным предпринимателем?",
    "Кто переживёт зомби-апокалипсис дольше всех?","Кто чаще всех говорит «я уже выхожу», ещё не начав собираться?"
  ].map((x,i)=>({id:"who-"+i,type:"who",title:"Кто из нас?",text:x,reward:"300 000 ₽",seconds:30})),
  ...[
    ["Тайный миллионер","Выбери любого игрока: он получает 500 000 ₽."],
    ["Обмен судьбами","Поменяйся балансом с любым игроком. Оба должны подтвердить."],
    ["Новогоднее проклятие","Следующий игрок выполняет своё задание голосом мультяшного персонажа."],
    ["Дед Мороз в ударе","Все желающие танцуют 10 секунд. Ведущий выбирает самый убедительный номер — +500 000 ₽."],
    ["Секретный союз","Выбери союзника. Вместе придумайте рекламный слоган вечеринки за 30 секунд. Ведущий решает — по 500 000 ₽."],
    ["Инфляция","Награда за следующее успешно выполненное задание удваивается."],
    ["Второй шанс","Выбери одного игрока: он может переиграть свой последний отказ."],
    ["Все против одного","Ведущий выбирает игрока. Тот за 30 секунд изображает новогодний корпоратив. Успех — +700 000 ₽."]
  ].map((x,i)=>({id:"chaos-"+i,type:"chaos",title:x[0],text:x[1],reward:"Особое событие",seconds:40}))
];

function drawCard(room) {
  let available = cards.filter(c => !room.usedCardIds.includes(c.id));
  if (!available.length) { room.usedCardIds = []; available = cards.slice(); }
  const card = available[Math.floor(Math.random() * available.length)];
  room.usedCardIds.push(card.id);
  return card;
}
function currentPlayer(room) { return room.players[room.turnIndex % room.players.length]; }
function nextTurn(room) {
  if (!room.players.length) return;
  room.turnIndex = (room.turnIndex + 1) % room.players.length;
  room.currentCard = null; room.deadline = null; room.pendingWho = null;
  emitRoom(room);
}
function requireHost(socket, room) {
  if (!room || !isHost(socket, room)) { socket.emit("app:error", "Это действие доступно только ведущему."); return false; }
  return true;
}

io.on("connection", socket => {
  socket.on("room:create", ({name, avatar}) => {
    name = cleanName(name);
    if (!name) return socket.emit("app:error", "Введите имя или псевдоним.");
    let roomCode; do { roomCode = code(); } while (rooms.has(roomCode));
    const playerId = makeId();
    const room = {
      code: roomCode, hostId: playerId, status:"lobby", round:0, turnIndex:0,
      currentCard:null, deadline:null, startedAt:null, endsAt:null,
      players:[{id:playerId,name,avatar:avatar || "🎅",balance:START_BALANCE,connected:true,ready:true}],
      usedCardIds:[], pendingWho:null, settings:{durationMinutes:60}
    };
    rooms.set(roomCode, room); socket.join(roomCode);
    socket.data.roomCode = roomCode; socket.data.playerId = playerId;
    socket.emit("room:joined", {playerId, room:safeRoom(room)}); emitRoom(room);
  });

  socket.on("room:join", ({code: rawCode,name,avatar}) => {
    const roomCode = String(rawCode || "").trim().toUpperCase();
    const room = rooms.get(roomCode); name = cleanName(name);
    if (!room) return socket.emit("app:error", "Комната не найдена. Проверьте код или ссылку.");
    if (!name) return socket.emit("app:error", "Введите имя или псевдоним.");
    if (room.status !== "lobby") return socket.emit("app:error", "Игра уже началась — присоединиться нельзя.");
    if (room.players.length >= 8) return socket.emit("app:error", "В комнате уже максимум 8 игроков.");
    const playerId = makeId();
    room.players.push({id:playerId,name,avatar:avatar || "🎄",balance:START_BALANCE,connected:true,ready:true});
    socket.join(roomCode); socket.data.roomCode=roomCode; socket.data.playerId=playerId;
    socket.emit("room:joined",{playerId,room:safeRoom(room)}); emitRoom(room);
  });

  socket.on("room:rejoin", ({code: rawCode, playerId}) => {
    const room=rooms.get(String(rawCode||"").toUpperCase());
    if (!room) return socket.emit("app:error","Комната уже закрыта или не найдена.");
    const p=room.players.find(x=>x.id===playerId);
    if (!p) return socket.emit("app:error","Игрок не найден. Попросите ведущего пригласить вас заново.");
    p.connected=true; socket.join(room.code); socket.data.roomCode=room.code; socket.data.playerId=playerId;
    socket.emit("room:joined",{playerId,room:safeRoom(room)}); emitRoom(room);
  });

  socket.on("room:start", () => {
    const room=getRoom(socket); if(!requireHost(socket,room)) return;
    if(room.players.length<2) return socket.emit("app:error","Для начала нужно минимум 2 игрока.");
    if(room.status!=="lobby") return;
    room.status="playing"; room.round=1; room.startedAt=Date.now(); room.endsAt=Date.now()+ROUND_SECONDS*1000;
    room.turnIndex=0; room.currentCard=drawCard(room); room.deadline=Date.now()+room.currentCard.seconds*1000;
    emitRoom(room);
  });

  socket.on("game:draw", () => {
    const room=getRoom(socket); if(!requireHost(socket,room)) return;
    if(room.status!=="playing") return;
    room.currentCard=drawCard(room); room.deadline=Date.now()+(room.currentCard.seconds||30)*1000;
    emitRoom(room);
  });

  socket.on("game:decision", ({decision,amount}) => {
    const room=getRoom(socket); if(!requireHost(socket,room)) return;
    if(room.status!=="playing" || !room.currentCard) return;
    const player=currentPlayer(room);
    if(!player) return;
    const card=room.currentCard;
    if(decision==="success") {
      let reward=Number(amount || parseInt(card.reward,10) || 0);
      if(card.type==="price" && decision==="success") reward=parseInt(card.reward.replace(/\D/g,""),10)||0;
      if(card.type==="who") reward=300000;
      if(card.type==="chaos") reward=0;
      player.balance+=reward;
    }
    if(decision==="bonus" && player) player.balance+=Number(amount||500000);
    if(decision==="penalty" && player) player.balance=Math.max(0,player.balance-Number(amount||250000));
    if(card.type==="who" && decision==="success" && room.pendingWho) {
      const target=room.players.find(p=>p.id===room.pendingWho);
      if(target) target.balance+=300000;
    }
    room.currentCard=null; room.deadline=null; room.pendingWho=null;
    emitRoom(room);
  });

  socket.on("game:next", () => {
    const room=getRoom(socket); if(!requireHost(socket,room)) return;
    if(room.status!=="playing") return;
    nextTurn(room);
  });

  socket.on("game:select-player", ({playerId}) => {
    const room=getRoom(socket); if(!requireHost(socket,room)) return;
    if(!room || !room.currentCard || room.currentCard.type!=="who") return;
    if(!room.players.some(p=>p.id===playerId)) return;
    room.pendingWho=playerId; emitRoom(room);
  });

  socket.on("game:finish", () => {
    const room=getRoom(socket); if(!requireHost(socket,room)) return;
    room.status="finished"; room.currentCard=null; room.deadline=null; emitRoom(room);
  });

  socket.on("room:reset", () => {
    const room=getRoom(socket); if(!requireHost(socket,room)) return;
    room.status="lobby"; room.round=0; room.turnIndex=0; room.currentCard=null; room.deadline=null;
    room.players.forEach(p=>p.balance=START_BALANCE); room.usedCardIds=[]; emitRoom(room);
  });

  socket.on("disconnect", () => {
    const room=getRoom(socket); if(!room) return;
    const p=room.players.find(x=>x.id===socket.data.playerId);
    if(p) p.connected=false;
    emitRoom(room);
  });
});

app.get("/health", (_req,res)=>res.json({ok:true,rooms:rooms.size}));
app.get("/room/:code", (req,res)=>{
  const room=rooms.get(req.params.code.toUpperCase());
  if(!room) return res.status(404).json({error:"not found"});
  res.json({code:room.code,status:room.status,players:room.players.length});
});
server.listen(PORT,()=>console.log(`Цена вопроса running on ${PORT}`));
