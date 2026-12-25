const tg = window.Telegram?.WebApp;
if (tg) { tg.ready(); tg.expand(); try { tg.setHeaderColor("#a51f2b"); tg.setBackgroundColor("#fffaf0"); } catch(e){} }
const socket = io();
const $ = id => document.getElementById(id);
let state = {playerId:null,room:null,avatar:"🎅",playerName:"",isHost:false,selectedWho:null,timerInterval:null};
const money = n => new Intl.NumberFormat("ru-RU").format(n) + " ₽";
const typeNames = {price:"ЦЕНА ВОПРОСА",skill:"ИСПЫТАЙ СЕБЯ",who:"КТО ИЗ НАС?",chaos:"НОВОГОДНИЙ ХАОС"};
function toast(msg){const el=$("toast");el.textContent=msg;el.classList.add("show");setTimeout(()=>el.classList.remove("show"),2600)}
function showScreen(name){document.querySelectorAll(".screen").forEach(s=>s.classList.remove("active"));$(name).classList.add("active")}
function setRoom(room){state.room=room;state.isHost=room.hostId===state.playerId;$("roomBadge").textContent="КОМНАТА "+room.code;$("roomBadge").classList.remove("hidden");renderRoom();if(room.status==="lobby")showScreen("lobby");else if(room.status==="playing")showScreen("game");else if(room.status==="finished"){renderResults();showScreen("result")}}
function renderRoom(){
 const r=state.room;if(!r)return;
 $("lobbyCode").textContent=r.code;$("playerCount").textContent=`${r.players.length}/8`;
 $("playerList").innerHTML=r.players.map(p=>`<div class="player-row"><div class="avatar-circle">${p.avatar}</div><div class="player-name">${esc(p.name)} ${p.connected?"":"<span class='player-meta'>(не в сети)</span>"}</div>${p.isHost?'<span class="host-pill">ВЕДУЩИЙ</span>':""}</div>`).join("");
 $("hostControls").classList.toggle("hidden",!state.isHost);$("guestNote").classList.toggle("hidden",state.isHost);
 $("startBtn").disabled=r.players.length<2;
 $("hostGameControls").classList.toggle("hidden",!state.isHost);$("guestGameNote").classList.toggle("hidden",state.isHost);
 renderGame();
}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function renderGame(){
 const r=state.room;if(!r)return;
 const p=r.players[r.turnIndex%r.players.length];$("turnTitle").textContent=p?`Ход: ${p.name}`:"Игра";
 $("currentPlayer").textContent=p?`${p.avatar} Сейчас играет: ${p.name}`:"";
 $("roundLabel").textContent=`РАУНД ${r.round||1} ИЗ 4`;
 $("roundProgress").style.width=`${Math.min(100,(r.round||1)*25)}%`;
 $("gamePlayers").innerHTML=[...r.players].sort((a,b)=>b.balance-a.balance).map((p,i)=>`<div class="score-row"><span class="rank">${i+1}</span><div class="avatar-circle">${p.avatar}</div><b class="player-name">${esc(p.name)}</b><span class="score">${money(p.balance)}</span></div>`).join("");
 const c=r.currentCard;
 if(!c){$("cardArea").innerHTML='<div class="card-back">🎁<span>ГОТОВЫ К СЛЕДУЮЩЕЙ КАРТОЧКЕ?</span></div>';$("drawBtn").classList.remove("hidden");$("decisionButtons").classList.add("hidden");$("whoPicker").classList.add("hidden");$("nextBtn").classList.add("hidden");}
 else{
  $("cardArea").innerHTML=`<div class="card-content"><div class="card-type">${typeNames[c.type]||c.title}</div><h3>${esc(c.title)}</h3><p>${esc(c.text)}</p><span class="reward">${esc(c.reward)}</span><div class="card-time">⏱ ${c.seconds||30} секунд</div></div>`;
  $("drawBtn").classList.add("hidden");$("decisionButtons").classList.remove("hidden");$("nextBtn").classList.remove("hidden");
  $("whoPicker").classList.toggle("hidden",c.type!=="who");
  if(c.type==="who"){$("whoPlayers").innerHTML=r.players.map(x=>`<button data-id="${x.id}" class="${r.pendingWho===x.id?"selected":""}">${x.avatar} ${esc(x.name)}</button>`).join("");$("whoPlayers").querySelectorAll("button").forEach(b=>b.onclick=()=>socket.emit("game:select-player",{playerId:b.dataset.id}));}
 }
 $("decisionButtons").classList.toggle("hidden",!state.isHost||!c);
 $("drawBtn").classList.toggle("hidden",!state.isHost||!!c);
 $("nextBtn").classList.toggle("hidden",!state.isHost||!!c);
 $("finishBtn").classList.toggle("hidden",!state.isHost);
 if(r.status==="playing") startTimer();
}
function startTimer(){
 clearInterval(state.timerInterval);const r=state.room;
 const update=()=>{const left=Math.max(0,Math.floor(((r.endsAt||Date.now()+3600000)-Date.now())/1000));$("timer").textContent=`${String(Math.floor(left/60)).padStart(2,"0")}:${String(left%60).padStart(2,"0")}`;if(left<=0&&state.isHost)socket.emit("game:finish")};
 update();state.timerInterval=setInterval(update,1000);
}
function renderResults(){
 const players=[...state.room.players].sort((a,b)=>b.balance-a.balance);
 const winner=players[0];$("winnerText").textContent=winner?`${winner.avatar} ${winner.name} — ${money(winner.balance)}!`: "Спасибо за игру!";
 $("finalRanking").innerHTML=players.map((p,i)=>`<div class="rank-row"><span class="rank-num">${i+1}</span><div class="avatar-circle">${p.avatar}</div><b>${esc(p.name)}</b><span>${money(p.balance)}</span></div>`).join("");
 $("resultHostControls").classList.toggle("hidden",!state.isHost);
}
function nameAndAvatar(){const name=$("playerName").value.trim();if(!name){toast("Сначала введи имя или псевдоним.");return null}state.playerName=name;return {name,avatar:state.avatar}}
document.querySelectorAll(".avatar").forEach(b=>b.onclick=()=>{document.querySelectorAll(".avatar").forEach(x=>x.classList.remove("selected"));b.classList.add("selected");state.avatar=b.textContent});
$("createBtn").onclick=()=>{const v=nameAndAvatar();if(v)socket.emit("room:create",v)};
$("joinBtn").onclick=()=>{const v=nameAndAvatar();if(!v)return;const code=$("roomCode").value.trim().toUpperCase();if(code.length!==5){toast("Введи пятизначный код комнаты.");return}socket.emit("room:join",{...v,code})};
$("startBtn").onclick=()=>socket.emit("room:start");
$("drawBtn").onclick=()=>socket.emit("game:draw");
$("successBtn").onclick=()=>socket.emit("game:decision",{decision:"success"});
$("declineBtn").onclick=()=>socket.emit("game:decision",{decision:"decline"});
$("nextBtn").onclick=()=>socket.emit("game:next");
$("finishBtn").onclick=()=>{if(confirm("Завершить игру и показать результаты?"))socket.emit("game:finish")};
$("againBtn").onclick=()=>socket.emit("room:reset");
$("homeBtn").onclick=()=>{showScreen("home");$("roomBadge").classList.add("hidden")};
$("copyCode").onclick=async()=>{try{await navigator.clipboard.writeText(state.room.code);toast("Код скопирован!")}catch(e){toast("Код комнаты: "+state.room.code)}};
$("shareBtn").onclick=()=>{const url=location.origin+location.pathname+"?room="+state.room.code;if(tg?.switchInlineQuery){tg.switchInlineQuery(url,[])}else if(navigator.share){navigator.share({title:"Цена вопроса",text:"Присоединяйся к нашей игре!",url}).catch(()=>{})}else{navigator.clipboard?.writeText(url);toast("Ссылка скопирована")}};
socket.on("room:joined",({playerId,room})=>{state.playerId=playerId;try{localStorage.setItem("cv_player",playerId);localStorage.setItem("cv_room",room.code)}catch(e){}setRoom(room)});
socket.on("room:update",room=>setRoom(room));
socket.on("app:error",msg=>toast(msg));
socket.on("connect",()=>{try{const playerId=localStorage.getItem("cv_player"),code=localStorage.getItem("cv_room");if(playerId&&code&&!state.playerId)socket.emit("room:rejoin",{playerId,code})}catch(e){}});
const params=new URLSearchParams(location.search);if(params.get("room"))$("roomCode").value=params.get("room").toUpperCase();
