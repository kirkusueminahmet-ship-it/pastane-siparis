// Pastacı ile ortak sipariş ve bakiye sitesi (Cloudflare Worker + D1).
// ANAHTAR (gizli adres parçası) kodda değil, Worker ayarlarında durur. Tutarlar kuruş olarak saklanır.
import SAYFA from "./sayfa.html";

const URUNLER = [
  "8 Kşl Çikolatalı", "6 Kşl Çikolatalı", "4 Kşl Çikolatalı",
  "8 Kşl Klasik Beyaz", "6 Kşl Klasik Beyaz", "4 Kşl Klasik Beyaz",
  "Adet Çikolatalı", "Adet Muzlu-Çikolatalı", "Adet Beyaz", "Adet Meyvali",
  "Ekler Büyük", "Ekler Küçük", "Tulumba", "Antepli Tulumba"
];
const KILOLU = ["Tulumba", "Antepli Tulumba"]; // kiloyla alınır, küsuratlı olabilir
const KURU = "Kuru Pasta (kg)", KURABIYE = "Adet Kurabiye"; // elle girilenler
const SUBELER = ["Koçarlı", "İncirliova"];
const KAYNAK = "https://kirkusueminahmet-ship-it.github.io";

const PUSH = /^https:\/\/([\w-]+\.)*(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)\//;

const json = (v, status = 200, h = {}) => new Response(JSON.stringify(v), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...h }
});
class Hata extends Error {}
const bugun = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Istanbul" });
const metin = (v, n) => String(v ?? "").trim().slice(0, n);
const tarihMi = t => /^\d{4}-\d\d-\d\d$/.test(t) && !isNaN(Date.parse(t));
const kim = v => ({ "Satıcı": "Satıcı", "Üretici": "Üretici", "Ahmet": "Satıcı", "Pastacı": "Üretici" })[v] || "?"; // eski adlar da tanınır

function kalemler(items) {
  const s = {};
  for (const u of URUNLER) {
    const kg = KILOLU.includes(u), n = kg ? Math.round(Number(items?.[u]) * 1000) / 1000 : Number(items?.[u]);
    if ((kg || Number.isInteger(n)) && n > 0 && n <= 999) s[u] = n;
  }
  return s;
}
const ayni = (a, b) => URUNLER.every(u => (a[u] || 0) === (b[u] || 0));

const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const bayt = s => new TextEncoder().encode(s);

// Satıcı şifresi SIFRE adlı gizli ayarda durur. Doğru girilince telefona bu jeton verilir; şifre değişirse geçersiz olur.
async function jeton(env) {
  const k = await crypto.subtle.importKey("raw", bayt(env.SIFRE), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(await crypto.subtle.sign("HMAC", k, bayt("satici:" + env.ANAHTAR)));
}
async function giris(env, d) {
  const sinir = Date.now() - 9e5;
  const r = await env.DB.prepare("SELECT COUNT(*) n FROM yanlis_giris WHERE zaman>?").bind(sinir).first();
  if (r.n >= 10) throw new Hata("Çok fazla yanlış deneme oldu. 15 dakika sonra tekrar deneyin.");
  if (!env.SIFRE || metin(d.sifre, 100) !== env.SIFRE) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM yanlis_giris WHERE zaman<=?").bind(sinir),
      env.DB.prepare("INSERT INTO yanlis_giris VALUES (?)").bind(Date.now())
    ]);
    throw new Hata("Şifre yanlış");
  }
  return { jeton: await jeton(env) };
}

// Bildirimler yalnızca satıcı şifresiyle girip izin veren cihazlara gider. İçerik taşımaz, metni telefondaki sw.js yazar.
const acikAnahtar = env => {
  const j = JSON.parse(env.VAPID), c = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), x => x.charCodeAt(0));
  return b64(new Uint8Array([4, ...c(j.x), ...c(j.y)]));
};
async function bildir(env, tek) {
  const l = tek ? [{ adres: tek }] : (await env.DB.prepare("SELECT adres FROM abone").all()).results;
  if (!l.length) return;
  const k = await crypto.subtle.importKey("jwk", JSON.parse(env.VAPID), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sonuc = await Promise.all(l.map(async ({ adres }) => {
    try {
      const g = b64(bayt(JSON.stringify({ typ: "JWT", alg: "ES256" }))) + "." +
        b64(bayt(JSON.stringify({ aud: new URL(adres).origin, exp: Math.floor(Date.now() / 1000) + 43200, sub: KAYNAK })));
      const imza = b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, k, bayt(g)));
      const r = await fetch(adres, { method: "POST", headers: { TTL: "86400", Urgency: "high", Authorization: `vapid t=${g}.${imza}, k=${acikAnahtar(env)}` } });
      if (r.status === 404 || r.status === 410) await env.DB.prepare("DELETE FROM abone WHERE adres=?").bind(adres).run();
      else if (!r.ok) console.error("bildirim", r.status, (await r.text()).slice(0, 200));
      return r.ok;
    } catch (e) { console.error("bildirim", String(e)); }
  }));
  return sonuc.every(Boolean);
}
const SW = `self.addEventListener("push",function(e){e.waitUntil(self.registration.showNotification("Pasta siparişi",{body:"Yeni sipariş var ya da bir sipariş değişti. Bakmak için dokunun.",tag:"onay",renotify:true,icon:"KOK/ikon.svg"}))});
self.addEventListener("notificationclick",function(e){e.notification.close();e.waitUntil(clients.matchAll({type:"window",includeUncontrolled:true}).then(function(l){for(var i=0;i<l.length;i++)if(new URL(l[i].url).pathname.indexOf("KOK")===0)return l[i].focus();return clients.openWindow("KOK")}))});`;
const IKON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#5D4037"/><text x="50" y="68" font-size="52" text-anchor="middle">🎂</text></svg>`;

async function govde(req) {
  const t = await req.text();
  if (t.length > 20000) throw new Hata("Çok büyük istek");
  try { return JSON.parse(t) || {}; } catch { throw new Hata("Geçersiz istek"); }
}

// Satıcının bakması gereken bir şey olduysa true döner.
// Şube sayfasından gelen sipariş. Aynı id tekrar gelirse günceller, eski tarihli kopyayı yok sayar.
async function siparisAl(db, d) {
  const id = metin(d.orderId, 60), ts = Number(d.ts);
  const p = /^(\d\d)\.(\d\d)\.(\d{4})$/.exec(d.date || "");
  const tarih = p ? `${p[3]}-${p[2]}-${p[1]}` : "";
  if (!id || !SUBELER.includes(d.branch) || !tarihMi(tarih) || !Number.isSafeInteger(ts) || ts <= 0 || ts > Date.now() + 864e5)
    throw new Hata("Geçersiz sipariş");
  const yeni = kalemler(d.items);
  const eski = await db.prepare("SELECT * FROM siparis WHERE id=?").bind(id).first();
  if (eski && eski.ts >= ts) return;
  if (eski?.durum === "teslim" || eski?.durum === "bekliyor") {
    // Üreticiye gitmiş veya teslim edilmiş sipariş kendiliğinden değişmez; değişiklik satıcıya sorulur.
    const r = await db.prepare("SELECT urun, adet FROM kalem WHERE siparis_id=?").bind(id).all();
    const simdi = Object.fromEntries(r.results.map(k => [k.urun, k.adet]));
    const fark = !ayni(simdi, yeni) || (eski.durum !== "teslim" && eski.tarih !== tarih);
    await db.prepare("UPDATE siparis SET ts=?, gec_degisiklik=? WHERE id=?")
      .bind(ts, fark ? JSON.stringify({ ...yeni, _tarih: tarih }) : null, id).run();
    return fark;
  }
  // Boş (silinmiş) sipariş "iptal" olarak kalır ki geç gelen eski kopya onu geri getirmesin.
  const durum = Object.keys(yeni).length ? "onay" : "iptal";
  if (!eski && durum === "iptal") return;
  await db.batch([
    db.prepare("INSERT INTO siparis (id,sube,tarih,saat,durum,ts) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET tarih=excluded.tarih, saat=excluded.saat, durum=excluded.durum, ts=excluded.ts")
      .bind(id, d.branch, tarih, metin(d.time, 5), durum, ts),
    db.prepare("DELETE FROM kalem WHERE siparis_id=?").bind(id),
    ...Object.entries(yeni).map(([u, n]) => db.prepare("INSERT INTO kalem (siparis_id,urun,adet) VALUES (?,?,?)").bind(id, u, n))
  ]);
  return durum === "onay" && eski?.durum !== "onay";
}

// onay: satıcının kararını bekliyor, bekliyor: üreticiye gitti, kendimiz: üreticiye gitmeyecek
async function durum(env, satici) {
  const db = env.DB;
  const sec = "s.durum='bekliyor'" + (satici ? " OR s.durum='onay' OR (s.durum='kendimiz' AND s.tarih>=date('now','-3 day'))" : "");
  const [s, k, f, h, t1, t2] = await db.batch([
    db.prepare("SELECT * FROM siparis s WHERE " + sec + " OR (s.durum='teslim' AND s.id IN (SELECT id FROM siparis WHERE durum='teslim' ORDER BY teslim_tarihi DESC, ts DESC LIMIT 200)) ORDER BY tarih, sube, ts"),
    db.prepare("SELECT k.* FROM kalem k JOIN siparis s ON s.id=k.siparis_id WHERE " + sec + " OR (s.durum='teslim' AND s.id IN (SELECT id FROM siparis WHERE durum='teslim' ORDER BY teslim_tarihi DESC, ts DESC LIMIT 200))"),
    db.prepare("SELECT * FROM fiyat"),
    db.prepare("SELECT * FROM hareket ORDER BY tarih DESC, olusma DESC LIMIT 300"),
    db.prepare("SELECT COALESCE(SUM(CAST(ROUND(k.adet*k.fiyat) AS INTEGER)),0) borc, COUNT(*)-COUNT(k.fiyat) eksik FROM kalem k JOIN siparis s ON s.id=k.siparis_id WHERE s.durum='teslim'"),
    db.prepare("SELECT COALESCE(SUM(CASE WHEN tur='odeme' THEN 0 ELSE tutar END),0) ek, COALESCE(SUM(CASE WHEN tur='odeme' THEN tutar ELSE 0 END),0) odenen FROM hareket WHERE silen IS NULL")
  ]);
  const by = {};
  for (const x of k.results) (by[x.siparis_id] ||= {})[x.urun] = { adet: x.adet, fiyat: x.fiyat };
  const a = t1.results[0], b = t2.results[0];
  return {
    acik: satici ? acikAnahtar(env) : undefined,
    bugun: bugun(), urunler: URUNLER, kuru: KURU, kurabiye: KURABIYE, kilolu: KILOLU,
    fiyatlar: Object.fromEntries(f.results.map(x => [x.urun, x.kurus])),
    siparisler: s.results.map(x => ({ ...x, ts: undefined, surum: x.ts, gec_degisiklik: x.gec_degisiklik && (satici || x.durum === "teslim") ? JSON.parse(x.gec_degisiklik) : null, kalemler: by[x.id] || {} })),
    hareketler: h.results,
    alinan: a.borc + b.ek, odenen: b.odenen, bakiye: a.borc + b.ek - b.odenen, fiyatsiz: a.eksik
  };
}

// Yalnızca satıcı: siparişin durumunu değiştirir. Şube o arada siparişi değiştirdiyse karar geçersizdir.
async function karar(db, d, eski, yeni) {
  if (kim(d.kim) !== "Satıcı") throw new Hata("Bunu yalnızca satıcı yapabilir");
  const r = await db.prepare(`UPDATE siparis SET durum=? WHERE id=? AND ts=? AND gec_degisiklik IS NULL AND durum IN (${eski.map(() => "?").join(",")})`).bind(yeni, d.id, d.surum ?? 0, ...eski).run();
  if (!r.meta.changes) throw new Hata("Sipariş az önce değişti, yeni haline bakın");
}

const islemler = {
  // Açılınca hemen bir deneme bildirimi gider.
  async abone(db, d, env) {
    if (d.kim !== "Satıcı") throw new Hata("Bunu yalnızca satıcı yapabilir");
    const a = String(d.adres || "");
    if (a.length > 1000 || !PUSH.test(a)) throw new Hata("Bu tarayıcıda bildirim açılamadı");
    await db.prepare("INSERT OR IGNORE INTO abone VALUES (?,?)").bind(a, Date.now()).run();
    if (!d.sessiz && !await bildir(env, a)) throw new Hata("Bildirim gönderilemedi, tekrar deneyin");
  },
  async aboneSil(db, d) { await db.prepare("DELETE FROM abone WHERE adres=?").bind(String(d.adres || "")).run(); },
  async onayla(db, d) { await karar(db, d, ["onay", "kendimiz"], "bekliyor"); },
  async kendimiz(db, d) { await karar(db, d, ["onay"], "kendimiz"); },
  async onayGeri(db, d) { await karar(db, d, ["bekliyor", "kendimiz"], "onay"); },
  async degisiklikUygula(db, d) {
    if (kim(d.kim) !== "Satıcı") throw new Hata("Bunu yalnızca satıcı yapabilir");
    const s = await db.prepare("SELECT * FROM siparis WHERE id=? AND durum='bekliyor'").bind(d.id).first();
    if (!s?.gec_degisiklik || s.ts !== d.surum) throw new Hata("Sipariş az önce değişti, yeni haline bakın");
    const g = JSON.parse(s.gec_degisiklik), yeni = Object.entries(kalemler(g));
    await db.batch([
      db.prepare("DELETE FROM kalem WHERE siparis_id=?").bind(d.id),
      ...yeni.map(([u, n]) => db.prepare("INSERT INTO kalem (siparis_id,urun,adet) VALUES (?,?,?)").bind(d.id, u, n)),
      db.prepare("UPDATE siparis SET gec_degisiklik=NULL, tarih=?, durum=? WHERE id=?").bind(g._tarih, yeni.length ? "bekliyor" : "iptal", d.id)
    ]);
  },
  async teslim(db, d) {
    await db.batch([
      db.prepare("UPDATE kalem SET fiyat=(SELECT kurus FROM fiyat f WHERE f.urun=kalem.urun) WHERE siparis_id=(SELECT id FROM siparis WHERE id=? AND durum='bekliyor')").bind(d.id),
      db.prepare("UPDATE siparis SET durum='teslim', teslim_tarihi=?, teslim_eden=? WHERE id=? AND durum='bekliyor'").bind(bugun(), kim(d.kim), d.id)
    ]);
  },
  async geri(db, d) {
    await db.batch([
      db.prepare("UPDATE kalem SET fiyat=NULL WHERE siparis_id=(SELECT id FROM siparis WHERE id=? AND durum='teslim')").bind(d.id),
      db.prepare("UPDATE siparis SET durum='bekliyor', teslim_tarihi=NULL, teslim_eden=NULL, gec_degisiklik=NULL WHERE id=? AND durum='teslim'").bind(d.id)
    ]);
  },
  async duzelt(db, d) {
    const s = await db.prepare("SELECT durum FROM siparis WHERE id=? AND durum<>'iptal'").bind(d.id).first();
    if (!s) throw new Hata("Sipariş bulunamadı");
    const yeni = kalemler(d.items), adlar = Object.keys(yeni);
    if (!adlar.length) throw new Hata("En az bir ürün kalmalı");
    const fiyat = s.durum === "teslim" ? "(SELECT kurus FROM fiyat WHERE urun=?2)" : "NULL";
    await db.batch([
      db.prepare(`DELETE FROM kalem WHERE siparis_id=? AND urun NOT IN (${adlar.map(() => "?").join(",")})`).bind(d.id, ...adlar),
      ...adlar.map(u => db.prepare(`INSERT INTO kalem (siparis_id,urun,adet,fiyat) VALUES (?1,?2,?3,${fiyat}) ON CONFLICT(siparis_id,urun) DO UPDATE SET adet=excluded.adet`).bind(d.id, u, yeni[u])),
      db.prepare("UPDATE siparis SET gec_degisiklik=NULL WHERE id=?").bind(d.id)
    ]);
  },
  async uyariKapat(db, d) { await db.prepare("UPDATE siparis SET gec_degisiklik=NULL WHERE id=?").bind(d.id).run(); },
  async siparisSil(db, d) { await db.prepare("UPDATE siparis SET durum='iptal' WHERE id=? AND durum IN ('onay','bekliyor','kendimiz')").bind(d.id).run(); },
  async fiyat(db, d) {
    if (![...URUNLER, KURU, KURABIYE].includes(d.urun)) throw new Hata("Ürün bulunamadı");
    if (!Number.isInteger(d.kurus) || d.kurus <= 0 || d.kurus > 1e8) throw new Hata("Geçersiz fiyat");
    await db.batch([
      db.prepare("INSERT INTO fiyat VALUES (?,?) ON CONFLICT(urun) DO UPDATE SET kurus=excluded.kurus").bind(d.urun, d.kurus),
      // Fiyatı girilmeden teslim edilmiş olanları tamamla; fiyatı belli olanlara dokunma.
      db.prepare("UPDATE kalem SET fiyat=? WHERE urun=? AND fiyat IS NULL AND siparis_id IN (SELECT id FROM siparis WHERE durum='teslim')").bind(d.kurus, d.urun)
    ]);
  },
  async hareket(db, d) {
    if (!["odeme", "kuru", "kurabiye", "diger"].includes(d.tur) || !tarihMi(d.tarih)) throw new Hata("Geçersiz kayıt");
    if (!Number.isInteger(d.tutar) || d.tutar <= 0 || d.tutar > 1e10) throw new Hata("Tutar yazın");
    const id = metin(d.id, 60); if (!id) throw new Hata("Geçersiz kayıt");
    const m = Number(d.miktar);
    await db.prepare("INSERT OR IGNORE INTO hareket (id,tur,tarih,aciklama,miktar,tutar,giren,olusma) VALUES (?,?,?,?,?,?,?,?)")
      .bind(id, d.tur, d.tarih, metin(d.aciklama, 200), m > 0 && m < 1e5 ? m : null, d.tutar, kim(d.kim), Date.now()).run();
  },
  // Kayıt tamamen silinmez, üstü çizili görünür; böylece iki taraf da ne olduğunu görür.
  async hareketSil(db, d) { await db.prepare("UPDATE hareket SET silen=? WHERE id=? AND silen IS NULL").bind(kim(d.kim), d.id).run(); }
};

export default {
  async fetch(req, env, ctx) {
    const yol = new URL(req.url).pathname;
    const cors = { "access-control-allow-origin": KAYNAK, "access-control-allow-headers": "content-type", "access-control-max-age": "86400" };
    const disari = yol === "/siparis";
    try {
      // Şube sayfasının kullandığı kapı: yalnızca sipariş bırakır, hiçbir şey okuyamaz.
      if (disari) {
        if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
        if (req.method !== "POST") return json({ hata: "Yok" }, 404);
        if (await siparisAl(env.DB, await govde(req))) ctx.waitUntil(bildir(env));
        return json({ ok: true }, 200, cors);
      }
      const kok = "/" + env.ANAHTAR;
      if (!env.ANAHTAR || (yol !== kok && !yol.startsWith(kok + "/"))) return new Response("Bulunamadı", { status: 404 });
      if (yol === kok) return new Response(SAYFA, {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex", "x-frame-options": "DENY" }
      });
      const ad = yol.slice(kok.length + 1);
      const dosya = { "sw.js": ["text/javascript", SW.replaceAll("KOK", kok)], "ikon.svg": ["image/svg+xml", IKON], "manifest.json": ["application/manifest+json", JSON.stringify({ name: "Pasta Siparişi", short_name: "Pasta", start_url: kok, scope: kok, display: "standalone", background_color: "#FFF8EE", theme_color: "#5D4037", icons: [{ src: kok + "/ikon.svg", sizes: "any", type: "image/svg+xml" }] })] }[ad];
      if (dosya) return new Response(dosya[1], { headers: { "content-type": dosya[0] + "; charset=utf-8", "cache-control": "no-cache", "service-worker-allowed": kok } });
      const gelen = req.headers.get("x-satici"), satici = !!gelen && gelen === await jeton(env);
      if (gelen && !satici) return json({ hata: "Satıcı girişi gerekiyor", cikis: true }, 401);
      if (ad === "durum") return json(await durum(env, satici));
      if (ad === "giris" && req.method === "POST") return json(await giris(env, await govde(req)));
      if (req.method !== "POST" || !Object.hasOwn(islemler, ad)) return json({ hata: "Yok" }, 404);
      const d = await govde(req);
      if (d.id !== undefined && typeof d.id !== "string") throw new Hata("Geçersiz istek");
      if (!satici && kim(d.kim) === "Satıcı") return json({ hata: "Satıcı girişi için sayfayı yenileyip şifreyi yazın", cikis: true }, 401);
      d.kim = satici ? "Satıcı" : kim(d.kim);
      await islemler[ad](env.DB, d, env);
      return json(await durum(env, satici));
    } catch (e) {
      const bizden = e instanceof Hata;
      if (!bizden) console.error(e);
      return json({ hata: bizden ? e.message : "Sunucu hatası" }, bizden ? 400 : 500, disari ? cors : {});
    }
  }
};
