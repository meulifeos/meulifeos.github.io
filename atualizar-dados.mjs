// Busca notícias do ge, vídeos do YouTube e a agenda de TV e guarda em /dados (rodado pelo GitHub Actions).
import { mkdir, readFile, writeFile } from "node:fs/promises";

const UA = "Mozilla/5.0 (compatible; LifeOS-dados/1.0)";
const CFG = JSON.parse(await readFile("config-dados.json", "utf8"));
await mkdir("dados", { recursive: true });

const dec = (s) =>
  String(s ?? "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .trim();

async function get(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "pt-BR,pt;q=0.9" } });
  if (!r.ok) throw new Error(url + " -> HTTP " + r.status);
  return r.text();
}

// grava só se o conteúdo mudou (ignora o carimbo "atualizado")
async function salvar(nome, obj) {
  const caminho = "dados/" + nome;
  let antigo = null;
  try { antigo = JSON.parse(await readFile(caminho, "utf8")); } catch {}
  const strip = (o) => JSON.stringify({ ...o, atualizado: 0 });
  if (antigo && strip(antigo) === strip(obj)) { console.log(nome, "sem mudanças"); return; }
  await writeFile(caminho, JSON.stringify(obj));
  console.log(nome, "gravado");
}

async function tarefa(nome, fn) {
  try { await fn(); } catch (e) { console.log("FALHOU", nome, e.message); }
}

// 1) ge.globo.com · Cruzeiro
await tarefa("ge", async () => {
  const x = await get(CFG.ge);
  const itens = [...x.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 30).map((m) => {
    const b = m[1], pick = (re) => (b.match(re) || [])[1];
    return {
      t: dec(pick(/<title>([\s\S]*?)<\/title>/)),
      l: dec(pick(/<link>([\s\S]*?)<\/link>/)),
      p: dec(pick(/<pubDate>([\s\S]*?)<\/pubDate>/)),
      img: dec(pick(/<media:content[^>]*url="([^"]+)"/)) || null,
    };
  }).filter((i) => i.t && i.l);
  if (!itens.length) throw new Error("sem itens");
  await salvar("ge-cruzeiro.json", { atualizado: Date.now(), itens });
});

// 2) YouTube
await tarefa("youtube", async () => {
  const id = CFG.youtube;
  const x = await get("https://www.youtube.com/feeds/videos.xml?channel_id=" + id);
  const nome = dec((x.match(/<author>\s*<name>([\s\S]*?)<\/name>/) || [])[1]);
  const videos = [...x.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].slice(0, 12).map((m) => ({
    id: (m[1].match(/<yt:videoId>(.*?)<\/yt:videoId>/) || [])[1],
    t: dec((m[1].match(/<title>([\s\S]*?)<\/title>/) || [])[1]),
    p: (m[1].match(/<published>(.*?)<\/published>/) || [])[1],
  })).filter((v) => v.id);
  if (!videos.length) throw new Error("sem vídeos");
  await salvar("youtube.json", { atualizado: Date.now(), canal: nome, id, videos });
});

// 3) Agenda de TV (Mantos do Futebol): hoje, amanhã e ontem
await tarefa("tv", async () => {
  const br = new Date(Date.now() - 3 * 3600e3); // horário de Brasília
  const ano = br.getUTCFullYear(), mesAtual = br.getUTCMonth() + 1;
  const dias = {};
  for (const url of CFG.tv) {
    let html;
    try { html = await get(url); } catch (e) { console.log("tv página falhou", url, e.message); continue; }
    const txt = dec(
      html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "")
        .replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<\/?(p|div|br|li|h\d|tr|td|span|strong|b|a)[^>]*>/gi, "\n")
        .replace(/<[^>]+>/g, "\n")
    );
    const linhas = txt.split(/\n+/).map((s) => s.trim()).filter(Boolean);
    let dia = null;
    for (let i = 0; i < linhas.length; i++) {
      const d = linhas[i].match(/^(?:Segunda|Terça|Quarta|Quinta|Sexta|Sábado|Domingo)(?:-feira)?\s*[–-]\s*(\d{2})\/(\d{2})$/i);
      if (d) {
        let a = ano; const mes = +d[2];
        if (mes + 6 < mesAtual) a++; else if (mes - 6 > mesAtual) a--;
        dia = `${a}-${d[2]}-${d[1]}`; dias[dia] = dias[dia] || []; continue;
      }
      const j = linhas[i].match(/^(\d{1,2})h(\d{2})\s*[–-]\s*(.+?)\s*[–-]\s*([^–-]+?)\s*$/);
      if (j && dia) {
        const canais = (linhas[i + 1] || "").match(/^Canais?:\s*(.+)$/i);
        const jogo = j[3].trim();
        if (!dias[dia].some((g) => g.h === j[1].padStart(2, "0") + ":" + j[2] && g.j === jogo))
          dias[dia].push({ h: j[1].padStart(2, "0") + ":" + j[2], j: jogo, c: j[4].trim(), tv: canais ? canais[1].trim() : "" });
      }
    }
  }
  if (!Object.values(dias).some((l) => l.length)) throw new Error("nenhum jogo lido");
  await salvar("tv.json", { atualizado: Date.now(), dias });
});
