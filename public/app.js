const tg = window.Telegram?.WebApp;
if (tg) { tg.ready(); tg.expand(); try { tg.setHeaderColor("#a51f2b"); tg.setBackgroundColor("#fffaf0"); } catch (e) {} }
const socket = io({ auth: { initData: tg?.initData || "" } });
const $ = id => document.getElementById(id);
let state = { playerId:null, room:null, avatar:"🎅", playerName:"", isHost:false, selectedWho:null, timerInterval:null, store:null, storeTab:"catalog" };
const money = n => new Intl.NumberFormat("ru-RU").format(n) + " ₽";
const number = n => new Intl.NumberFormat("ru-RU").format(Number(n || 0));
const typeNames = { price:"ЦЕНА ВОПРОСА", skill:"ИСПЫТАЙ СЕБЯ", who:"КТО ИЗ НАС?", chaos:"НОВОГОДНИЙ ХАОС" };
function toast(msg) { const el=$("toast"); el.textContent=msg; el.classList.add("show"); setTimeout(()=>el.classList.remove("show"),3000); }
function showScreen(name) { document.querySelectorAll(".screen").forEach(s=>s.classList.remove("active")); $(name).classList.add("active"); }
function esc(s) { return String(s ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function setRoom(room) {
  state.room=room; state.isHost=room.hostId===state.playerId;
  $("roomBadge").textContent="КОМНАТА "+room.code; $("roomBadge").classList.remove("hidden");
  renderRoom();
  if(room.status==="lobby") showScreen("lobby");
  else if(room.status==="playing") showScreen("game");
  else if(room.status==="finished") { renderResults(); showScreen("result"); }
}
function renderRoom() {
  const r=state.room; if(!r)return;
  $("lobbyCode").textContent=r.code; $("playerCount").textContent=`${r.players.length}/8`;
  $("playerList").innerHTML=r.players.map(p=>`<div class="player-row"><div class="avatar-circle">${esc(p.avatar)}</div><div class="player-name">${esc(p.name)} ${p.connected?"":"<span class='player-meta'>(не в сети)</span>"}</div>${p.isHost?'<span class="host-pill">СОЗДАТЕЛЬ</span>':""}</div>`).join("");
  $("hostControls").classList.toggle("hidden",!state.isHost); $("guestNote").classList.toggle("hidden",state.isHost);
  $("startBtn").disabled=r.players.length<2;
  $("guestGameNote").classList.toggle("hidden",state.isHost || r.status!=="playing");
  $("finishBtn").classList.toggle("hidden",!state.isHost);
  renderGame();
}
function renderGame() {
  const r=state.room; if(!r)return;
  const p=r.players[r.turnIndex%r.players.length];
  const card=r.currentCard;
  $("turnTitle").textContent=p?`Ход: ${p.name}`:"Игра";
  $("currentPlayer").textContent=p?`${p.avatar} ${p.name} — ${card?.mode==="solo"?"сейчас твой выбор":"карточка для всей компании"}`:"";
  $("roundLabel").textContent=`РАУНД ${r.round||1} ИЗ ${r.roundsTotal||4}`;
  const progress=r.turnsTotal?Math.min(100,((r.turnCount||0)/r.turnsTotal)*100):0;
  $("roundProgress").style.width=`${progress}%`;
  $("gamePlayers").innerHTML=[...r.players].sort((a,b)=>b.balance-a.balance).map((player,i)=>`<div class="score-row"><span class="rank">${i+1}</span><div class="avatar-circle">${esc(player.avatar)}</div><b class="player-name">${esc(player.name)}</b><span class="score">${money(player.balance)}</span></div>`).join("");
  if(!card) {
    $("cardArea").innerHTML='<div class="card-back">🎁<span>ГОТОВИМ СЛЕДУЮЩУЮ КАРТОЧКУ…</span></div>';
    $("answerPanel").innerHTML=""; $("answerPanel").classList.add("hidden");
  } else {
    const modeHint={
      solo:"Отвечает только игрок, чей ход. Выбери один вариант — деньги начислятся автоматически.",
      quiz:"Все отвечают одновременно. За правильный ответ начисляется награда.",
      challenge:"Игрок выполняет задание, остальные голосуют — засчитать его или нет.",
      vote:"Все тайно выбирают одного другого игрока. Большинство определит победителя карточки.",
      groupChoice:"Каждый выбирает свой конверт. Итог и выигрыш рассчитает игра."
    }[card.mode]||"Выбери вариант ответа.";
    $("cardArea").innerHTML=`<div class="card-content"><div class="card-type">${esc(typeNames[card.type]||card.title)}</div><h3>${esc(card.title)}</h3><p>${esc(card.text)}</p><span class="reward">${esc(card.reward||"Выбери ответ")}</span><div class="card-time">${esc(modeHint)}</div></div>`;
    const panel=$("answerPanel"); panel.classList.remove("hidden");
    const answered=(card.submittedPlayerIds||[]).includes(state.playerId);
    const count=(card.submittedPlayerIds||[]).length;
    const total=card.mode==="solo"?1:card.mode==="challenge"?Math.max(1,r.players.length-1):r.players.length;
    if(card.status==="resolved") {
      const result=card.result||{};
      const entries=(result.entries||[]).map(entry=>{
        const sign=Number(entry.delta)>0?"+":"";
        const delta=Number(entry.delta)?`<b class="result-delta">${sign}${money(entry.delta)}</b>`:'<b class="result-delta">0 ₽</b>';
        const detail=entry.selection?`<small>${esc(entry.selection)}</small>`:entry.role?`<small>${esc(entry.role)}</small>`:"";
        const outcome=entry.outcome&&entry.outcome!==entry.selection?`<small>${esc(entry.outcome)}</small>`:"";
        return `<div class="answer-result-row"><span>${esc(entry.avatar||"🎄")} ${esc(entry.name||"Игрок")}</span>${delta}${detail}${outcome}</div>`;
      }).join("");
      const votes=(result.voteList||[]).length?`<div class="vote-result">${result.voteList.map(v=>`<span>${esc(v.avatar)} ${esc(v.name)} — ${v.count}</span>`).join("")}</div>`:"";
      panel.innerHTML=`<div class="result-panel"><b>ИТОГ КАРТОЧКИ</b><h3>${esc(result.headline||"Ответы приняты")}</h3>${card.mode==="quiz"?`<p>Правильный вариант: ${esc(card.choices?.[card.correctIndex]?.label||"—")}</p>`:""}${votes}<div class="answer-result-list">${entries||"<p>Никто не успел ответить.</p>"}</div><small>Следующая карточка появится автоматически.</small></div>`;
    } else {
      let content="";
      if(card.mode==="solo") {
        if(p?.id!==state.playerId) content=`<div class="waiting-answer">Сейчас выбирает ${esc(p?.name||"игрок")}. Твой ход будет дальше.</div>`;
        else if(answered) content='<div class="waiting-answer">✅ Твой выбор принят. Ждём завершения хода.</div>';
        else content=`<div class="answer-options">${(card.choices||[]).map((choice,i)=>`<button class="answer-option" data-answer="${i}">${esc(choice.label)}</button>`).join("")}</div>`;
      } else if(card.mode==="challenge") {
        if(p?.id===state.playerId) content='<div class="waiting-answer">🎭 Выполни задание! Остальные участники голосуют, засчитать его или нет.</div>';
        else if(answered) content='<div class="waiting-answer">✅ Твой голос принят. Ждём остальных участников.</div>';
        else content=`<div class="answer-options">${(card.choices||[]).map((choice,i)=>`<button class="answer-option" data-answer="${i}">${esc(choice.label)}</button>`).join("")}</div>`;
      } else if(card.mode==="vote") {
        if(answered) content='<div class="waiting-answer">🗳️ Твой голос принят. Он останется тайным до завершения голосования.</div>';
        else content=`<div class="answer-options player-votes">${r.players.filter(x=>x.id!==state.playerId).map(x=>`<button class="answer-option" data-answer="${esc(x.id)}">${esc(x.avatar)} ${esc(x.name)}</button>`).join("")}</div>`;
      } else {
        if(answered) content='<div class="waiting-answer">✅ Ответ принят. Ждём остальных игроков.</div>';
        else content=`<div class="answer-options">${(card.choices||[]).map((choice,i)=>`<button class="answer-option" data-answer="${i}">${String.fromCharCode(65+i)}. ${esc(choice.label)}</button>`).join("")}</div>`;
      }
      panel.innerHTML=`<div class="answer-head"><b>${card.mode==="solo"?"ТВОЙ ВЫБОР":"ВЫБЕРИ ОТВЕТ"}</b><span>${count}/${total} ответили</span></div>${content}<div id="cardCountdown" class="card-countdown">Ответы принимаются до окончания таймера</div>`;
      panel.querySelectorAll("[data-answer]").forEach(button=>button.onclick=()=>{
        if(button.disabled)return;
        panel.querySelectorAll("button").forEach(b=>b.disabled=true);
        socket.emit("game:answer",{value:button.dataset.answer});
      });
    }
  }
  $("hostGameControls").classList.toggle("hidden",!state.isHost);
  $("finishBtn").classList.toggle("hidden",!state.isHost);
  if(r.status==="playing") startTimer();
}
function startTimer() {
  if(state.timerInterval) return;
  const update=()=>{
    const r=state.room; if(!r || r.status!=="playing") return;
    const left=Math.max(0,Math.floor(((r.endsAt||Date.now()+3600000)-Date.now())/1000));
    $("timer").textContent=`${String(Math.floor(left/60)).padStart(2,"0")}:${String(left%60).padStart(2,"0")}`;
    const cardLeft=r.deadline?Math.max(0,Math.ceil((r.deadline-Date.now())/1000)):0;
    const cardCountdown=$("cardCountdown"); if(cardCountdown) cardCountdown.textContent=`До завершения ответов: ${cardLeft} сек.`;
  };
  update(); state.timerInterval=setInterval(update,1000);
}
function renderResults() {
  const players=[...state.room.players].sort((a,b)=>b.balance-a.balance);
  const top=players[0]; const tied=players.filter(p=>p.balance===top?.balance);
  $("winnerText").textContent=!top?"Спасибо за игру!":tied.length>1?`Ничья! Победители: ${tied.map(p=>p.name).join(", ")} — ${money(top.balance)}.`:`${top.avatar} ${top.name} — ${money(top.balance)}!`;
  $("finalRanking").innerHTML=players.map((p,i)=>`<div class="rank-row"><span class="rank-num">${i+1}</span><div class="avatar-circle">${esc(p.avatar)}</div><b>${esc(p.name)}</b><span>${money(p.balance)}</span></div>`).join("");
  $("resultHostControls").classList.toggle("hidden",!state.isHost);
  if(state.timerInterval){clearInterval(state.timerInterval);state.timerInterval=null;}
}
function nameAndAvatar() {
  const name=$("playerName").value.trim();
  if(!name){toast("Сначала введи имя или псевдоним.");return null;}
  state.playerName=name; return {name,avatar:state.avatar};
}

// ---------- Store ----------
async function storeRequest(path, method="POST", payload={}) {
  const initData=tg?.initData || "";
  const response=await fetch(path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify({initData,...payload})});
  const data=await response.json().catch(()=>({error:"Сервер вернул непонятный ответ."}));
  if(!response.ok) throw new Error(data.error||"Не удалось выполнить запрос.");
  return data;
}
function statusText(status) { return ({pending:"Ожидает подтверждения",approved:"Подтверждён",delivered:"Выдан",rejected:"Отклонён · очки возвращены"})[status]||status; }
function showStoreMessage(message, isError=false) {
  const box=$("storeMessage"); box.textContent=message; box.classList.remove("hidden");
  box.style.background=isError?"#f9e4e2":"#e8f1e9"; box.style.color=isError?"#a51f2b":"#145b3b";
}
function switchStoreTab(tab) {
  state.storeTab=tab;
  $("storeCatalogPane").classList.toggle("hidden",tab!=="catalog");
  $("storeOrdersPane").classList.toggle("hidden",tab!=="orders");
  $("storeAdminPane").classList.toggle("hidden",tab!=="admin");
  $("storeCatalogTab").classList.toggle("active",tab==="catalog");
  $("storeOrdersTab").classList.toggle("active",tab==="orders");
  $("storeAdminTab").classList.toggle("active",tab==="admin");
}
async function openStore() {
  showScreen("store"); switchStoreTab("catalog");
  $("storeMessage").classList.add("hidden");
  await loadStore();
}
async function loadStore() {
  if(!tg?.initData) {
    $("storePoints").textContent="—";
    $("storeUserLabel").textContent="Открой Mini App через Telegram, чтобы привязать очки к аккаунту.";
    $("giftGrid").innerHTML='<div class="empty-state">Магазин и накопительные очки доступны при запуске внутри Telegram.</div>';
    showStoreMessage("Сейчас приложение открыто не из Telegram. Нажми кнопку «Играть» в чате с ботом.",true);
    return;
  }
  try {
    const data=await storeRequest("/api/store/bootstrap");
    state.store=data;
    $("storePoints").textContent=number(data.user.points);
    $("homePoints").textContent=`Твой баланс: ${number(data.user.points)} очков`;
    $("storeUserLabel").textContent=`${data.user.display_name} · Telegram ID: ${data.user.telegram_id}`;
    $("storeAdminTab").classList.toggle("hidden",!data.isAdmin);
    renderGifts(data.gifts||[]); renderOrders(data.orders||[]);
    if(data.conversion) showStoreMessage("Как начисляются очки: "+data.conversion+".");
    if(data.isAdmin) await loadAdmin();
  } catch(error) {
    $("giftGrid").innerHTML='<div class="empty-state">Не удалось загрузить магазин.</div>';
    showStoreMessage(error.message,true);
  }
}
function renderGifts(gifts) {
  if(!gifts.length) {
    $("giftGrid").innerHTML='<div class="empty-state">🎁 Каталог пока пуст. Скоро здесь появятся реальные подарки!<br>Администратор сможет добавить их через вкладку «Управление».</div>';
    return;
  }
  const pointsNow=Number(state.store?.user?.points||0);
  $("giftGrid").innerHTML=gifts.map(g=>{
    const available=g.stock===null||g.stock===undefined||Number(g.stock)>0;
    const canBuy=available&&pointsNow>=Number(g.price_points);
    const stockText=g.stock===null||g.stock===undefined?"В наличии":`Осталось: ${number(g.stock)}`;
    const real=g.real_price_rub==null?"":`<div class="gift-real">Реальная цена: ${money(Number(g.real_price_rub))}</div>`;
    return `<article class="gift-card"><div class="gift-emoji">${esc(g.emoji)}</div><h3>${esc(g.name)}</h3><p>${esc(g.description||"Реальный подарок за бонусные очки")}</p><div class="gift-price">${number(g.price_points)} очков</div>${real}<div class="gift-real">${esc(stockText)}</div><button class="primary" data-buy-id="${Number(g.id)}" ${canBuy?"":"disabled"}>${!available?"Нет в наличии":canBuy?"Обменять очки":"Не хватает очков"}</button></article>`;
  }).join("");
  $("giftGrid").querySelectorAll("[data-buy-id]").forEach(button=>button.onclick=()=>redeemGift(Number(button.dataset.buyId)));
}
function renderOrders(orders) {
  if(!orders.length) { $("myOrders").innerHTML='<div class="empty-state">Пока нет заявок. Выбери подарок в каталоге, когда накопишь очки.</div>'; return; }
  $("myOrders").innerHTML=orders.map(o=>`<div class="order-card"><div class="order-top"><div class="order-title">${esc(o.gift_emoji)} ${esc(o.gift_name)} · №${o.id}</div><span class="status ${esc(o.status)}">${statusText(o.status)}</span></div><div class="order-meta">Списано: ${number(o.points_spent)} очков · ${new Date(o.created_at).toLocaleString("ru-RU")}</div></div>`).join("");
}
async function redeemGift(giftId) {
  const gift=state.store?.gifts?.find(x=>Number(x.id)===giftId);
  if(!gift || !confirm(`Обменять ${number(gift.price_points)} очков на «${gift.name}»?`)) return;
  try {
    const result=await storeRequest("/api/store/redeem","POST",{giftId});
    toast("Заявка на подарок отправлена! 🎁");
    await loadStore(); switchStoreTab("orders");
  } catch(error) { toast(error.message); }
}
async function loadAdmin() {
  try {
    const data=await storeRequest("/api/store/admin/overview");
    renderAdminGifts(data.gifts||[]); renderAdminOrders(data.orders||[]);
  } catch(error) { showStoreMessage(error.message,true); }
}
function renderAdminGifts(gifts) {
  if(!gifts.length) { $("adminGiftList").innerHTML='<div class="empty-state">Пока ни одного подарка.</div>'; return; }
  $("adminGiftList").innerHTML=gifts.map(g=>`<div class="admin-item"><div class="order-top"><b>${esc(g.emoji)} ${esc(g.name)}</b><span class="status ${g.active?"approved":"rejected"}">${g.active?"Активен":"Скрыт"}</span></div><div class="order-meta">${number(g.price_points)} очков · ${g.real_price_rub==null?"цена не указана":money(Number(g.real_price_rub))} · ${g.stock==null?"без лимита":"остаток: "+number(g.stock)}</div><div class="admin-item-actions"><button data-toggle-gift="${g.id}" data-active="${g.active?"1":"0"}">${g.active?"Скрыть":"Вернуть в каталог"}</button></div></div>`).join("");
  $("adminGiftList").querySelectorAll("[data-toggle-gift]").forEach(b=>b.onclick=async()=>{
    try { await storeRequest(`/api/store/admin/gifts/${b.dataset.toggleGift}`,"PATCH",{active:b.dataset.active!=="1"}); await loadAdmin(); await loadStore(); }
    catch(e){toast(e.message);}
  });
}
function renderAdminOrders(orders) {
  if(!orders.length) { $("adminOrderList").innerHTML='<div class="empty-state">Заявок пока нет.</div>'; return; }
  $("adminOrderList").innerHTML=orders.map(o=>{
    let buttons="";
    if(o.status==="pending") buttons=`<button data-order="${o.id}" data-status="approved">Подтвердить</button><button class="danger" data-order="${o.id}" data-status="rejected">Отклонить и вернуть очки</button>`;
    if(o.status==="approved") buttons=`<button data-order="${o.id}" data-status="delivered">Отметить как выданный</button><button class="danger" data-order="${o.id}" data-status="rejected">Отменить и вернуть очки</button>`;
    return `<div class="admin-item"><div class="order-top"><b>${esc(o.gift_emoji)} ${esc(o.gift_name)} · №${o.id}</b><span class="status ${esc(o.status)}">${statusText(o.status)}</span></div><div class="order-meta">Игрок: ${esc(o.display_name)} · ID ${esc(o.telegram_id)}<br>Списано: ${number(o.points_spent)} очков · ${new Date(o.created_at).toLocaleString("ru-RU")}</div>${buttons?`<div class="admin-item-actions">${buttons}</div>`:""}</div>`;
  }).join("");
  $("adminOrderList").querySelectorAll("[data-order]").forEach(b=>b.onclick=async()=>{
    const verb=b.dataset.status==="rejected"?"отклонить заявку и вернуть очки":b.dataset.status==="delivered"?"отметить подарок как выданный":"подтвердить заявку";
    if(!confirm(`Точно ${verb}?`)) return;
    try { await storeRequest(`/api/store/admin/orders/${b.dataset.order}`,"PATCH",{status:b.dataset.status}); toast("Статус заявки обновлён."); await loadAdmin(); }
    catch(e){toast(e.message);}
  });
}

// Game controls
$("createBtn").onclick=()=>{const v=nameAndAvatar();if(v)socket.emit("room:create",v)};
$("joinBtn").onclick=()=>{const v=nameAndAvatar();if(!v)return;const code=$("roomCode").value.trim().toUpperCase();if(code.length!==5){toast("Введи пятизначный код комнаты.");return}socket.emit("room:join",{...v,code})};
$("startBtn").onclick=()=>socket.emit("room:start");
$("finishBtn").onclick=()=>{if(confirm("Завершить игру досрочно и определить победителя по текущим очкам?"))socket.emit("game:finish")};
$("againBtn").onclick=()=>socket.emit("room:reset");
$("homeBtn").onclick=()=>{showScreen("home");$("roomBadge").classList.add("hidden")};
$("copyCode").onclick=async()=>{try{await navigator.clipboard.writeText(state.room.code);toast("Код скопирован!")}catch(e){toast("Код комнаты: "+state.room.code)}};
$("shareBtn").onclick=()=>{const url=location.origin+location.pathname+"?room="+state.room.code;if(tg?.switchInlineQuery){tg.switchInlineQuery(url,[])}else if(navigator.share){navigator.share({title:"Цена вопроса",text:"Присоединяйся к нашей игре!",url}).catch(()=>{})}else{navigator.clipboard?.writeText(url);toast("Ссылка скопирована")}};

document.querySelectorAll(".avatar").forEach(b=>b.onclick=()=>{document.querySelectorAll(".avatar").forEach(x=>x.classList.remove("selected"));b.classList.add("selected");state.avatar=b.textContent});
$("openStoreBtn").onclick=openStore;
$("resultStoreBtn").onclick=openStore;
$("storeBackBtn").onclick=()=>{if(state.room?.status==="finished")showScreen("result");else showScreen("home")};
$("storeCatalogTab").onclick=()=>switchStoreTab("catalog");
$("storeOrdersTab").onclick=()=>switchStoreTab("orders");
$("storeAdminTab").onclick=()=>switchStoreTab("admin");
$("giftForm").onsubmit=async event=>{
  event.preventDefault();
  const payload={name:$("giftName").value,emoji:$("giftEmoji").value,description:$("giftDescription").value,pricePoints:$("giftPricePoints").value,realPriceRub:$("giftRealPrice").value,stock:$("giftStock").value};
  try {
    await storeRequest("/api/store/admin/gifts","POST",payload);
    $("giftForm").reset(); $("giftEmoji").value="🎁"; toast("Подарок добавлен в каталог!"); await loadAdmin(); await loadStore(); switchStoreTab("admin");
  } catch(error) { toast(error.message); }
};

socket.on("room:joined",({playerId,room})=>{state.playerId=playerId;try{localStorage.setItem("cv_player",playerId);localStorage.setItem("cv_room",room.code)}catch(e){}setRoom(room)});
socket.on("room:update",room=>setRoom(room));
socket.on("app:error",msg=>toast(msg));
socket.on("store:reward-result",result=>{toast(result.message);if(result.ok&&$("store").classList.contains("active"))loadStore()});
socket.on("connect_error",error=>{console.warn("Socket connection:",error.message)});
socket.on("connect",()=>{try{const playerId=localStorage.getItem("cv_player"),code=localStorage.getItem("cv_room");if(playerId&&code&&!state.playerId)socket.emit("room:rejoin",{playerId,code})}catch(e){}});
const params=new URLSearchParams(location.search);if(params.get("room"))$("roomCode").value=params.get("room").toUpperCase();
