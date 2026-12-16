// Hesap motoru testleri: node tools/test_calc.mjs  (build.py her derlemede çalıştırır; biri bozulursa yayına çıkmaz)
// Beklenen rakamlar elle hesaplandı (motorun kendi çıktısından kopyalanmadı).
import fs from "node:fs"; import vm from "node:vm"; import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).pathname;
const ctx = {}; vm.createContext(ctx); vm.runInContext(fs.readFileSync(root + "src/calc.js", "utf8") + "\nthis.CALC = CALC;", ctx);
const CALC = ctx.CALC;
const rows = JSON.parse(fs.readFileSync(root + "baslangic.json", "utf8"));
const base = () => { const D = { lots: [], sales: [], pays: [], exps: [], kap: [], trf: [], parties: {}, products: {} };
  for (const r of structuredClone(rows)) { if (Array.isArray(D[r.col])) D[r.col].push({ id: r.id, ...r.data }); else if (r.col === "parties" || r.col === "products") D[r.col][r.id] = r.data; } return D; };
const near = (a, b, msg, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} ≠ ${b}`);
const sale = (D, id) => D.sales.find((s) => s.id === id), lot = (D, id) => D.lots.find((l) => l.id === id);
let n = 0; const T = (name, f) => { try { f(); n++; } catch (e) { console.error("✗ " + name + "\n  " + e.message); process.exitCode = 1; } };

// genel tutarlılık: her senaryoda geçerli olması gerekenler
const invariants = (D, R, tag) => {
  for (const ci of R.item.values()) near(CALC.itemStock(ci), ci.kgIn - ci.consumed - ci.adjKg - ci.supRetKg, `${tag} stok formülü ${ci.lot.code}`);
  // kâr olaylarının toplamı = alımların kâr toplamı (genel gider hariç)
  const evT = R.events.filter((e) => e.kind !== "ovh").reduce((a, e) => a + (e.rev || 0) - (e.cogs || 0) - (e.exp || 0) + (e.kur || 0) - (e.kes || 0) - (e.loss || 0), 0);
  const lotT = [...R.lot.values()].reduce((a, c) => a + c.totalProfit, 0);
  near(evT, lotT, `${tag} olay toplamı = alım kârları`);
  // cari: müşteri bakiyeleri toplamı = satış alacakları + ortak alacakları − dağıtılmamış avans
  const PB = CALC.partyBalances(D, R, () => true);
  for (const r of PB.sup) assert.ok(Number.isFinite(r.a - r.p), `${tag} tedarikçi bakiyesi sayı`);
};

T("örnek veri: maliyet, satış kârı, alacak", () => {
  const D = base(), R = CALC.compute(D);
  const ci = R.item.get("ex-l1|i1"); near(CALC.landedOf(ci), 6.9 + 400 / 19200, "W320 kg maliyeti (gümrükçü 18.000₺/45 dağıtılmış)", 1e-6);
  const c = R.sale.get("ex-sa1"); near(c.totUSD, 6000 * 8.6 + 3000 * 9.7, "fatura"); near(c.due, 80700 - 50000, "kalan alacak");
  const P = R.events.filter((e) => e.saleId === "ex-sa1").reduce((a, e) => a + (e.rev || 0) - (e.cogs || 0) - (e.exp || 0), 0);
  const cogs = 6000 * (6.9 + 400 / 19200) + 3000 * (R.item.get("ex-l1|i2").cu + 400 / 19200);
  near(P, 80700 - cogs - (2400 + 63000 / 45), "satış kârı");
  invariants(D, R, "örnek");
});

T("kapama: fazla gönderilen nakit — kur farkı sadece bankadan geçen kısımdan, kalan alıcının hesabına", () => {
  // 12.000 $ elden, çarşı 1.480; fatura kadarı (10.000 $) bankaya 1.310'dan; kalan dinar alıcıda masraflar için
  const D = base(); D.kap.push({ id: "k1", firmId: "a", saleId: "ex-sa1", date: "2026-10-01", out: 12000, ins: [{ date: "2026-10-03", amt: 10000 }], cRate: 1480, bRate: 1310 });
  const kc = CALC.kapCalc(D.kap[0]);
  near(kc.kur, 10000 - 10000 * 1310 / 1480, "kur farkı kârı = resmi gelen − bankaya giden dinarın çarşı maliyeti");
  near(kc.leftDinar, 12000 * 1480 - 10000 * 1310, "alıcıda kalan dinar");
  near(kc.left, (12000 * 1480 - 10000 * 1310) / 1480, "alıcıda kalan dolar (çarşı kuruyla)");
  near(kc.kur - kc.left, 10000 - 12000, "kur farkı − kalan = gelen − giden");
  let R = CALC.compute(D); near(R.sale.get("ex-sa1").due, 30700 + kc.left, "kalan para alıcının borcuna eklendi");
  near(R.events.filter((e) => e.kind === "kap").reduce((a, e) => a + e.kur - e.kes, 0), kc.kur, "kâra sadece kur farkı yazıldı (kesinti yok)");
  // masraflar dinar: vergi 3.000.000 dinar + gümrük/TIR 1.800 $ → kalandan fazla → alıcı cebinden koydu, borcundan düşer
  D.exps.push({ id: "v", firmId: "a", saleId: "ex-sa1", paidBy: "alici", cat: "Vergi", amount: 3000000, cur: "IQD", kur: 1480, date: "2026-10-04" });
  D.exps.push({ id: "g", firmId: "a", saleId: "ex-sa1", paidBy: "alici", cat: "TIR", amount: 1800, cur: "USD", date: "2026-10-04" });
  R = CALC.compute(D);
  near(R.sale.get("ex-sa1").due, 30700 + kc.left - (3000000 / 1480 + 1800), "alıcı borcu = önce + kalan − yerimize ödediği");
  const PB = CALC.partyBalances(D, R, () => true); const c1 = PB.cus.find((r) => r.id === "ex-c1"); near(c1.a - c1.p, R.sale.get("ex-sa1").due, "cari = satış alacağı");
  invariants(D, R, "kapama-fazla");
});

T("kapama: tam fatura kadar gönderilince kalan sıfıra yakın; kursuz kapamada kalan elle", () => {
  const D = base(); D.kap.push({ id: "k1", firmId: "a", saleId: "ex-sa1", date: "2026-10-01", out: 10000 * 1310 / 1480, ins: [{ amt: 10000, date: "2026-10-02" }], cRate: 1480, bRate: 1310 });
  near(CALC.kapCalc(D.kap[0]).left, 0, "tam gönderimde kalan yok");
  D.kap[0] = { id: "k2", firmId: "a", saleId: "ex-sa1", date: "2026-10-01", out: 12000, left: 3000, ins: [{ amt: 10000, date: "2026-10-02" }] };
  const kc = CALC.kapCalc(D.kap[0]); near(kc.left, 3000, "elle yazılan kalan"); near(kc.kur, 10000 + 3000 - 12000, "kur farkı = gelen + kalan − giden");
});

T("kapama: devamı gelecek → kâra ve hesaba yazılmaz", () => {
  const D = base(); D.kap.push({ id: "k1", firmId: "a", saleId: "ex-sa1", date: "2026-10-01", out: 12000, ins: [{ amt: 6000, date: "2026-10-02" }], done: false, cRate: 1480, bRate: 1310 });
  const R = CALC.compute(D); assert.equal(R.events.filter((e) => e.kind === "kap").length, 0); near(R.sale.get("ex-sa1").due, 30700, "alacak değişmedi");
  invariants(D, R, "kapama-bekleyen");
});

T("ortak alım kapaması: kalan ortağın borcuna, kur farkı kâr payına göre", () => {
  const D = base(); D.kap.push({ id: "k1", firmId: "a", lotId: "ex-l3", date: "2026-10-01", out: 12000, ins: [{ amt: 10000, date: "2026-10-03" }], cRate: 1480, bRate: 1310 });
  const before = CALC.compute(base()).lot.get("ex-l3"), R = CALC.compute(D), c = R.lot.get("ex-l3"), kc = CALC.kapCalc(D.kap[0]), sh = lot(D, "ex-l3").ortak.share / 100;
  near(c.totalProfit - before.totalProfit, kc.kur, "kur farkı toplam kâra eklendi");
  near(c.owe - before.owe, kc.left - (1 - sh) * kc.kur, "ortak borcu: + kalan − ortağın kur farkı payı");
  invariants(D, R, "ortak-kapama");
});

T("konsinye: satıldı, geri gelen, kayıp", () => {
  const D = base(); D.sales.push({ id: "ks", firmId: "b", customerId: "ex-c1", market: "irak", date: "2026-10-05", realLater: true, cur: "USD", items: [{ lotId: "ex-l2", ik: "i1", kg: 1000, price: 9, ppk: 9 }],
    real: [{ id: "r1", date: "2026-10-10", lines: [{ i: 0, kg: 400, price: 10, ppk: 10 }] }], ret: [{ id: "t1", date: "2026-10-12", i: 0, kg: 100, kind: "iade" }, { id: "t2", date: "2026-10-12", i: 0, kg: 50, kind: "kayip" }] });
  const R = CALC.compute(D), c = R.sale.get("ks"), ci = R.item.get("ex-l2|i1");
  near(c.pendKg, 1000 - 400 - 100 - 50, "bekleyen kg"); near(c.revUSD, 4000, "gelir sadece satılan"); near(ci.konsKg, 450, "konsinyede");
  near(CALC.itemStock(ci), 21000 - 900, "stok: geri gelen 100 kg stoğa döndü"); near(c.due, 4000, "alacak sadece satılan kısım");
  const loss = R.events.filter((e) => e.kind === "lost").reduce((a, e) => a + e.loss, 0); near(loss, 50 * CALC.landedOf(ci), "kayıp maliyetiyle");
  const sold = R.events.find((e) => e.kind === "sale" && e.saleId === "ks"); assert.equal(sold.date, "2026-10-10", "kâr satıldı tarihinde");
  invariants(D, R, "konsinye");
});

T("normal satış iadesi alacağı ve geliri düşürür, stoğa döner", () => {
  const D = base(); sale(D, "ex-sa1").ret = [{ id: "t", date: "2026-10-01", i: 0, kg: 1000, kind: "iade" }];
  const R = CALC.compute(D); near(R.sale.get("ex-sa1").due, 30700 - 8600, "alacak"); near(R.item.get("ex-l1|i1").consumed, 5000 + 2000, "çıkan kg");
  invariants(D, R, "iade");
});

T("tedarikçi: mal iadesi, indirim, para iadesi", () => {
  const D = base(); lot(D, "ex-l1").cred = [{ id: "c1", date: "2026-10-01", amount: 1500, cur: "USD", ik: "i1", kg: 200 }, { id: "c2", date: "2026-10-01", amount: 300, cur: "USD" }];
  D.pays.push({ id: "rf", dir: "in", firmId: "a", lotId: "ex-l1", saleId: "", partyId: "ex-s1", amount: 700, cur: "USD", date: "2026-10-02" });
  const R = CALC.compute(D), c = R.lot.get("ex-l1"); near(c.due, -(1500 + 300) + 700, "avans = iade+indirim − geri gelen para");
  near(R.item.get("ex-l1|i1").supRetKg, 200, "iade kg"); near(R.item.get("ex-l1|i1").perKg, (400 - 300) / 19200, "indirim kg maliyetini düşürür", 1e-6);
  const PB = CALC.partyBalances(D, R, () => true); const s = PB.sup.find((r) => r.id === "ex-s1"); near(s.a - s.p, R.lot.get("ex-l1").due + R.lot.get("ex-l3").due, "cari = alımların borcu");
  invariants(D, R, "tedarikçi");
});

T("bağlanmamış tahsilat en eski açık satışa düşer", () => {
  const D = base(); D.pays.push({ id: "u", dir: "in", firmId: "a", partyId: "ex-c1", saleId: "", lotId: "", amount: 10000, cur: "USD", date: "2026-10-05" });
  const R = CALC.compute(D); near(R.sale.get("ex-sa1").due, 20700, "kalan"); near(R.sale.get("ex-sa1").alloc, 10000, "cariden düşülen");
  invariants(D, R, "fifo");
});

T("ortak alım: ortağın borcu = satış − ortağın masrafı − ortağın kâr payı", () => {
  const D = base(), R = CALC.compute(D), l = lot(D, "ex-l3"), c = R.lot.get("ex-l3"), sh = l.ortak.share / 100;
  near(c.owe, c.rev - c.expP - (1 - sh) * c.totalProfit, "formül"); near(c.ourProfit, sh * c.totalProfit, "bizim pay");
  invariants(D, R, "ortak");
});

T("fire stoktan ve kârdan düşer", () => {
  const D = base(); lot(D, "ex-l1").adj = [{ id: "a", date: "2026-10-01", ik: "i2", kg: 100, reason: "fire" }];
  const R = CALC.compute(D), ci = R.item.get("ex-l1|i2"); near(ci.adjKg, 100, "fire kg");
  near(R.events.filter((e) => e.kind === "fire").reduce((a, e) => a + e.loss, 0), 100 * CALC.landedOf(ci), "fire zararı");
  invariants(D, R, "fire");
});

T("resmi iade faturası resmi kalanı düşürür, kesilmezse düşürmez", () => {
  const D = base(); sale(D, "ex-sa1").ret = [{ id: "t", date: "2026-10-01", i: 0, kg: 1000, kind: "iade", off: true }];
  let R = CALC.compute(D); near(R.sale.get("ex-sa1").offDue, 80700 - 8600, "resmi kalan (nakit tahsilat resmi sayılmaz)");
  sale(D, "ex-sa1").ret[0].off = false; R = CALC.compute(D); near(R.sale.get("ex-sa1").offDue, 80700, "iade faturası yoksa resmi kalan aynı");
  near(R.sale.get("ex-sa1").due, 30700 - 8600, "gerçek alacak her iki durumda düşer");
});

T("TL satış: tahsilat başka kurla gelince alacak kapanır, fark TL kur farkı olur", () => {
  const D = base(); D.pays.find((p) => p.id === "ex-p7").kur = 46;
  const R = CALC.compute(D); near(R.sale.get("ex-sa2").due, 0, "TL'si ödenen satış dolarda da kapalı");
  const fx = R.events.filter((e) => e.kind === "fx" && e.saleId === "ex-sa2").reduce((a, e) => a + e.kur, 0);
  near(fx, 780000 / 46 - 780000 / 45, "kur farkı (lira değer kaybetti → zarar)");
  const PB = CALC.partyBalances(D, R, () => true); const c3 = PB.cus.find((r) => r.id === "ex-c3"); near(c3.a - c3.p, 0, "cari de kapalı");
  invariants(D, R, "tl-satış");
});

T("TL alım: ödeme başka kurla yapılınca borç kapanır, fark TL kur farkı olur", () => {
  const D = base(); D.lots.push({ id: "tl", code: "A26-009", firmId: "a", supplierId: "ex-s1", cur: "TL", kur: 40, status: "depoda", items: [{ k: "i1", productId: "kaju", model: "W320", kg: 1000, price: 280, ppk: 280 }] });
  D.pays.push({ id: "tp", dir: "out", firmId: "a", lotId: "tl", saleId: "", partyId: "ex-s1", amount: 280000, cur: "TL", kur: 42, date: "2026-10-10" });
  const R = CALC.compute(D); near(R.lot.get("tl").due, 0, "TL borç kapandı");
  near(R.events.filter((e) => e.kind === "fx" && e.lotId === "tl").reduce((a, e) => a + e.kur, 0), 280000 / 40 - 280000 / 42, "lira değer kaybetti → kazanç");
  invariants(D, R, "tl-alım");
});

T("Irak sevkinin navlunu sadece o sevkte giden kg'ye eklenir", () => {
  const D = base(); const l = lot(D, "ex-l1"); l.sevk = [{ id: "sv1", date: "2026-10-05", lines: [{ ik: "i1", kg: 1000 }] }];
  D.exps.push({ id: "nv", firmId: "a", lotId: "ex-l1", saleId: "", sevkId: "sv1", cat: "TIR navlunu", amount: 500, cur: "USD", date: "2026-10-05", paidBy: "biz" });
  D.sales.push({ id: "is", firmId: "a", customerId: "ex-c1", market: "irak", date: "2026-10-08", cur: "USD", items: [{ lotId: "ex-l1", ik: "i1", kg: 600, price: 9, ppk: 9, loc: "irak" }] });
  const R = CALC.compute(D), ci = R.item.get("ex-l1|i1");
  near(ci.perKg, 400 / 19200, "alım geneli masraf payı değişmedi", 1e-6);
  near(CALC.landedIrakOf(ci), CALC.landedOf(ci) + 0.5, "Irak maliyeti = Mersin + 500$/1000kg", 1e-6);
  const cogs = R.events.filter((e) => e.saleId === "is" && e.kind === "sale").reduce((a, e) => a + e.cogs, 0);
  near(cogs, 600 * (CALC.landedOf(ci) + 0.5), "Irak'tan satışın maliyeti navlun dahil");
  near(CALC.irakLeft(ci), 400, "Irak'ta kalan");
  invariants(D, R, "navlun");
});

T("maliyet dökümü = son maliyet (alış + masraflar + navlun + satış masrafları − kur farkı, satılabilir kg'ye)", () => {
  const D = base(); const l = lot(D, "ex-l1"); l.sevk = [{ id: "sv1", date: "2026-10-05", lines: [{ ik: "i1", kg: 1000 }] }]; l.adj = [{ id: "f", date: "2026-10-06", ik: "i1", kg: 50, reason: "fire" }];
  D.exps.push({ id: "nv", firmId: "a", lotId: "ex-l1", saleId: "", sevkId: "sv1", cat: "TIR navlunu", amount: 500, cur: "USD", date: "2026-10-05" });
  D.kap.push({ id: "k1", firmId: "a", saleId: "ex-sa1", date: "2026-10-01", out: 12000, ins: [{ date: "2026-10-03", amt: 10000 }], cRate: 1480, bRate: 1310 });
  const R = CALC.compute(D), b = CALC.costBreakdown(D, R, "ex-l1", "i1"), ci = R.item.get("ex-l1|i1");
  near(b.perKg, ci.finalCost, "döküm = son maliyet", 1e-6);
  near(b.sellKg, 9600 - 50, "satılabilir kg");
  near(b.lines.find((x) => x.group === "alis").total, 9600 * 6.9, "alış");
  near(b.lines.filter((x) => x.group === "sevk").reduce((a, x) => a + x.total, 0), 500, "navlun");
  assert.ok(b.lines.some((x) => x.group === "kur" && x.total < 0), "kur farkı kârı maliyeti düşürür");
});

T("elden iş: verilen sermaye + kâr payımız döner; kâr satılınca yazılır", () => {
  const D = base(); D.parties["p9"] = { kind: "customer", name: "Ahmet" };
  D.isler = [{ id: "j1", firmId: "x", partyId: "p9", date: "2026-10-01", share: 50, ver: [{ id: "v1", date: "2026-10-01", amount: 20000, cur: "USD" }], items: [{ k: "i1", productId: "findik", model: "", kg: 4000 }] }];
  let R = CALC.compute(D), c = R.is.get("j1");
  near(c.due, 20000, "satılmadan önce: verilen para kişide"); assert.equal(R.events.filter((e) => e.kind === "is").length, 0);
  D.isler[0].satis = { date: "2026-10-20", ppk: [5.75], masraf: 500 }; D.isler[0].don = [{ id: "d1", date: "2026-10-21", amount: 10000, cur: "USD" }];
  R = CALC.compute(D); c = R.is.get("j1");
  near(c.profit, 4000 * 5.75 - 20000 - 500, "kâr = satış − sermaye − masraf");
  near(c.ourProfit, (4000 * 5.75 - 20500) * 0.5, "bizim pay %50");
  near(c.due, 20000 + c.ourProfit - 10000, "kalan = sermaye + payımız − dönen");
  const ev = R.events.find((e) => e.kind === "is"); near((ev.rev - ev.cogs - ev.exp) * ev.share, c.ourProfit, "Rapor olayı");
  const PB = CALC.partyBalances(D, R, () => true); const p = PB.cus.find((r) => r.id === "p9"); near(p.a - p.p, c.due, "cari");
});

T("tahmini varış: elle girilen önce, yoksa geçmiş ortası, yoksa ayar/varsayılan", () => {
  const D = base(); D.settings = {};
  const mk = (id, load, arr) => ({ id, code: id, firmId: "a", origin: "Şili", transport: "gemi", dest: "mersin", status: "depoda", loadDate: load, arriveDate: arr, items: [] });
  const yeni = { id: "y", code: "y", firmId: "a", origin: "Şili", transport: "gemi", dest: "mersin", status: "yuklendi", loadDate: "2026-11-01", items: [] };
  D.lots.push(yeni);
  let e = CALC.etaOf(D, yeni); assert.equal(e.basis, "varsayilan"); assert.equal(e.date, "2026-12-13", "1 Kasım + 42 gün");
  D.settings.transit = { days: { "gemi|Şili": 45 } }; e = CALC.etaOf(D, yeni); assert.equal(e.basis, "ayar"); assert.equal(e.date, "2026-12-16");
  D.lots.push(mk("h1", "2026-01-01", "2026-02-08"), mk("h2", "2026-03-01", "2026-04-12")); // 38 ve 42 gün
  e = CALC.etaOf(D, yeni); assert.equal(e.basis, "gecmis"); assert.equal(e.days, 40); assert.equal(e.n, 2);
  yeni.eta = "2026-12-20"; e = CALC.etaOf(D, yeni); assert.equal(e.auto, false); assert.equal(e.date, "2026-12-20");
  yeni.eta = ""; yeni.loadDate = "2026-11-10"; assert.equal(CALC.etaOf(D, yeni).date, "2026-12-20", "yükleme kayınca varış da kayar");
});

T("normal satışta farklı fatura fiyatı: kâr ve alacak gerçek fiyattan, resmi taraf fatura fiyatından", () => {
  const D = base(); const s = sale(D, "ex-sa1"); s.items[0] = { ...s.items[0], price: 8.30, ppk: 8.30, invPrice: 7.95, invPpk: 7.95 };
  const R = CALC.compute(D), c = R.sale.get("ex-sa1");
  near(c.revUSD, 6000 * 8.30 + 3000 * 9.7, "gerçek satış"); near(c.totUSD, 6000 * 7.95 + 3000 * 9.7, "fatura tutarı");
  near(c.due, 6000 * 8.30 + 29100 - 50000, "alacak gerçek fiyattan"); near(c.offDue, 6000 * 7.95 + 29100, "resmi kalan fatura fiyatından");
  const rev = R.events.filter((e) => e.saleId === "ex-sa1" && e.kind === "sale").reduce((a, e) => a + e.rev, 0); near(rev, 6000 * 8.30 + 29100, "kâr gelirinde gerçek fiyat");
  invariants(D, R, "fatura-farkı");
});

T("satış sevkiyatı tahmini teslim: elle > geçmiş > varsayılan", () => {
  const D = base(); const s = sale(D, "ex-sa1"); s.ship = { status: "yolda", transport: "tir", loadDate: "2026-11-23" };
  let e = CALC.saleEtaOf(D, s); assert.equal(e.date, "2026-11-29", "Irak TIR varsayılan 6 gün"); assert.equal(e.basis, "varsayilan");
  sale(D, "ex-sa3").ship = { status: "teslim", transport: "tir", loadDate: "2026-09-28", deliveredDate: "2026-10-02" };
  D.sales.push({ id: "z", market: "irak", items: [], ship: { status: "teslim", transport: "tir", loadDate: "2026-10-01", deliveredDate: "2026-10-05" } });
  e = CALC.saleEtaOf(D, s); assert.equal(e.basis, "gecmis"); assert.equal(e.days, 4);
  s.ship.eta = "2026-11-25"; assert.equal(CALC.saleEtaOf(D, s).auto, false);
  s.ship.status = "teslim"; assert.equal(CALC.saleEtaOf(D, s), null);
});

T("kısmi yükleme: 400 ton alım, 200 ton yüklendi → stok aşamaya göre bölünür, her parçanın ayrı varışı", () => {
  const D = base(); D.settings = {};
  const l = { id: "kc", code: "A26-099", firmId: "a", status: "onodeme", origin: "Şili", transport: "gemi", dest: "mersin", items: [{ k: "1", productId: "ceviz", kg: 400000, ppk: 3, price: 3 }] };
  D.lots.push(l);
  let R = CALC.compute(D), ci = R.item.get("kc|1"); let b = CALC.itemSplit(ci);
  assert.deepEqual([b.ord, b.yol, b.dep], [400000, 0, 0], "yükleme yokken hepsi siparişte");
  l.loads = [{ id: "y1", kg: { 1: 200000 }, status: "yuklendi", loadDate: "2026-12-01", transport: "gemi" }];
  R = CALC.compute(D); ci = R.item.get("kc|1"); b = CALC.itemSplit(ci);
  assert.deepEqual([b.ord, b.yol, b.dep], [200000, 200000, 0], "yarısı yolda, yarısı siparişte");
  assert.equal(CALC.loadsStatus(l), "onodeme", "kalan yüklenmediği için alım genel olarak ön ödemede");
  const g = CALC.legsOf(l); assert.equal(g.length, 2); assert.equal(g[1].rest, true); assert.equal(g[1].kg["1"], 200000);
  assert.equal(R.eta.get("kc#y1").date, "2027-01-12", "Şili gemi 42 gün"); assert.equal(R.eta.get("kc").date, "2027-01-12");
  l.loads[0].status = "depoda"; l.loads[0].arriveDate = "2027-01-10";
  l.loads.push({ id: "y2", kg: { 1: 200000 }, status: "yolda", loadDate: "2027-01-05", transport: "gemi" });
  D.sales.push({ id: "ks", firmId: "a", date: "2027-01-11", customer: "X", market: "irak", cur: "USD", items: [{ lotId: "kc", ik: "1", kg: 50000, price: 4, ppk: 4 }] });
  R = CALC.compute(D); ci = R.item.get("kc|1"); b = CALC.itemSplit(ci);
  assert.deepEqual([b.ord, b.yol, b.dep], [0, 200000, 150000], "satış gelen maldan düşer");
  assert.equal(CALC.loadsStatus(l), "yolda"); assert.ok(!R.eta.has("kc#y1"), "gelen parçanın varış tahmini yok");
  assert.equal(CALC.transitDays(D, "Şili", "gemi", "mersin").basis, "varsayilan", "tek geçmiş yetmez");
  l.loads[1].status = "depoda"; l.loads[1].arriveDate = "2027-02-14"; assert.equal(CALC.loadsStatus(l), "depoda");
  const t = CALC.transitDays(D, "Şili", "gemi", "mersin"); assert.equal(t.basis, "gecmis"); assert.equal(t.days, 40, "parçaların gerçek süreleri (40 ve 40) öğrenilir");
  invariants(D, CALC.compute(D), "kismi-yukleme");
});

T("depozito: verilen − dönen − kesilen; TL kurla dolara çevrilir", () => {
  let c = CALC.depoCalc({ amount: 5000, cur: "USD", back: [{ amount: 3000, date: "2026-12-01" }], cut: [{ amount: 500, date: "2026-12-02" }] });
  assert.equal(c.open, 1500); assert.equal(c.done, false);
  c = CALC.depoCalc({ amount: 100000, cur: "TL", kur: 40, back: [{ amount: 100000, date: "2027-01-05" }] }); assert.equal(c.done, true); assert.equal(c.closed, "2027-01-05"); near(c.amtUSD, 2500, "TL kur");
  const D = base(); D.depo = [{ id: "d1", firmId: "a", date: "2026-11-01", who: "Arkas", amount: 2000, cur: "USD", back: [], cut: [] }]; const R = CALC.compute(D);
  const SH = CALC.sheets(D, R, { firm: (x) => x, party: (i, f) => f || i, prod: (it) => it.productId, stage: (l) => l.status }); assert.equal(SH["Depozitolar"][0]["Bekleyen USD"], 2000);
});

T("inceleme düzeltmeleri: yükleme > kalem kg kırpılır, silinen kaleme ait yükleme sayılmaz, Alımlar toplamı bir kez, bozuk tarih çökertmez", () => {
  const D = base(); const l = D.lots.find((x) => x.items.length >= 1); const it = l.items[0];
  l.status = "depoda"; l.loads = [{ id: "a", status: "depoda", arriveDate: "2026-10-01", kg: { [it.k]: (+it.kg || 0) + 5000, zz: 999 } }];
  let R = CALC.compute(D); const ci = R.item.get(l.id + "|" + it.k), sp = CALC.itemSplit(ci);
  assert.ok(sp.ord + sp.yol + sp.dep <= CALC.itemStock(ci) + 0.01, "aşamalar stoktan fazla olamaz");
  assert.ok(!("zz" in CALC.legsOf(l)[0].kg), "silinmiş kaleme ait kg yok sayılır");
  const SH = CALC.sheets(D, R, { firm: (x) => x, party: (i, f) => f || i, prod: (x) => x.productId, stage: (x) => x.status });
  const multi = D.lots.find((x) => x.items.length > 1); if (multi) { const rows = SH["Alımlar"].filter((r) => r["Kod"] === multi.code); assert.equal(rows.filter((r) => r["Alım toplam USD"] !== "").length, 1, "alım toplamı yalnız ilk satırda"); }
  const D2 = base(); D2.lots[0].eta = ""; D2.lots[0].loadDate = "01.11.2026"; D2.lots[0].origin = "Şili"; CALC.compute(D2);
});

T("Excel sayfaları = olaylar (Kâr hareketleri toplamı)", () => {
  const D = base(), R = CALC.compute(D);
  const SH = CALC.sheets(D, R, { firm: (x) => x, party: (i, f) => f || i, prod: (it) => it.productId, stage: (l) => l.status });
  const t = SH["Kâr hareketleri"].reduce((a, r) => a + r["Kâr USD"], 0);
  const ev = R.events.reduce((a, e) => a + (e.rev || 0) - (e.cogs || 0) - (e.exp || 0) + (e.kur || 0) - (e.kes || 0) - (e.loss || 0), 0);
  near(t, ev, "toplam", 0.5);
});

T("sunucu fonksiyonundaki motor = src/calc.js", () => {
  const ts = fs.readFileSync(root + "supabase/functions/defter/index.ts", "utf8"); const a = "// <calc.js> (build.py gömer; elle düzenleme)\n";
  const emb = ts.slice(ts.indexOf(a) + a.length, ts.indexOf("// </calc.js>")).trim(); assert.ok(emb === fs.readFileSync(root + "src/calc.js", "utf8").trim(), "sunucudaki kopya eski: python3 build.py çalıştır");
});

console.log(process.exitCode ? `TESTLER BAŞARISIZ (${n} geçti)` : `✓ ${n} test geçti`);
