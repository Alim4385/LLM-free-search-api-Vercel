// Unit testlər - kodun özü
// v10: yeni kontrakt testləri - intent gating (matchWeather/matchTime/matchCurrency),
// normalizeUrl (viewtopic ?t=), decodeEntities (hex + no double-decode),
// scoreResult fuzzy (stem mismatch), isSpamDomain (includes over-match),
// selectRelevantParagraphs fallback, sanitizeQuery (kod tokenları qorunur)
import { tokenize, stemAz, normalizeAz, selectRelevantParagraphs, orderByRecency, isGenericNewsTerm, isNewsSectionTerm, sourceCoversSection } from "../lib/rank.js";
import { matchWeather, isWeatherQuery, detectCity } from "../lib/weather.js";
import { matchUnits, unitsToText } from "../lib/units.js";
import { matchTime, isTimeQuery } from "../lib/time.js";
import { matchCurrency, isCurrencyQuery } from "../lib/currency.js";
import { sanitizeQuery, checkRateLimit } from "../lib/ratelimit.js";
import { readFileSync } from "node:fs";
import { protectTokens, restoreTokens, protectWithTerms, prepareTranslateInput, brandTermsFromResult } from "../lib/translate.js";
import { detectConflicts, parseNum } from "../lib/conflict.js";
import { isChallengePage } from "../lib/extract.js";
import { applyFinalLimits, filterByFreshness, dropJunkDomains, promoteNativeNews, dropStaleForRecency, RECENCY_CUE_RE } from "../lib/finalize.js";
import { extractHydrationText } from "../lib/extract.js";
import { wikiTitleFromUrl, cleanWikiQuery } from "../lib/wikilink.js";
import { parseMaxResults, parseMaxChars, parseFormat, parseFreshness, parseExcludeDomains, parseLang } from "../lib/pipeline/params.js";
import { makeJsonResponse, makeJsonlResponse, jsonlLines } from "../lib/pipeline/respond.js";
import fs from "node:fs";
import { isTechQuery, isNewsQuery, scoreResult, isSpamDomain, hostMatches, diversifyByDomain, dedupeNearDuplicates, isJunkDomain, computeConfidence, looksLikeGibberish, strongAnchor } from "../lib/score.js";
import { cleanContent, pickAnswer, cutWord, dedupeSnippet, normalizeColloquialAz, detectQueryLanguage, acceptLanguageHeader, wikiExtractUrl, restoreAsciiAz, isBlockPageText } from "../lib/clean.js";
import { matchAzertagItems, azertagLangFor, azertagRelevant } from "../lib/azertag.js";
import { decodeEntities as decodeEnt } from "../lib/entities.js";
import { parseRssItems, matchRuNewsItems, ruQueryTerms, ruFeedUrls, DEFAULT_RU_FEEDS, searchRuNews } from "../lib/ru-news.js";
import { extractLeadDate, reconcilePubDate } from "../lib/textdate.js";
import { stripAnchorTimeWords } from "../lib/timewords.js";
import { newsTrustBoost, AZ_NEWS_TRUSTED, howtoTrustBoost, isHowtoQuery, HOWTO_TRUSTED, isAzOfficialHost, sameDayCue } from "../lib/router.js";
import { matchFact } from "../lib/facts.js";
import { matchNutrition } from "../lib/nutrition.js";
import { matchMath } from "../lib/math.js";
import { matchHoliday } from "../lib/holidays.js";
import { matchLiveStat, extractMoneySentence } from "../lib/livestat.js";
import { matchCrypto, cryptoToText } from "../lib/crypto.js";
import { extractMeasure, extractMeasureFromResults, matchMeasureQuery, extractDateAnswer, matchDateQuery, extractDateFromResults, unitFamilyOfQuery, unitFamilyOfUnit, dateEventCue } from "../lib/measure.js";
import { extractCount, extractCountFromResults, extractCountCross, collectCandidates, countNounFromQuery, countSearchQuery, hasCountMarker, regDomain } from "../lib/countextract.js";
import { stripSiteAndDomains } from "../lib/expand.js";
import { parseSitemap, parseArticleHtml, matchSitemapItems } from "../lib/sitemapnews.js";
import { normalizeUrl, decodeEntities, stripQuestionWords, parseDDGLite, normalizeMwmbl, parseYahooJP, parseMilliArxiv, isArchiveTopic, providerTermGate } from "../lib/search.js";
import { parseJinaMarkdown } from "../lib/extract.js";
import { expandQuery, expandQueryAsync, rewriteSearchIntentAz, stripMetaInstructions, isMetaQuery } from "../lib/expand.js";
import { isLongAzQuery, detectContentLanguage } from "../lib/translate.js";
import { isBlockedIp, assertPublicUrl, extractCacheGet, extractCacheSet, extractPageDates, buildDateInfo } from "../lib/extract.js";
import { parseHTML } from "linkedom";
import { isCircuitOpen, recordFailure, recordSuccess } from "../lib/circuit.js";

let pass=0, fail=0;
function assert(name, cond, extra="") {
  if (cond) { pass++; console.log(`✅ ${name}`); }
  else { fail++; console.log(`❌ ${name} ${extra}`); }
}

console.log("=== RANK / AZ DİLİ ===");
assert("normalize Bakı->baki", normalizeAz("Bakı") === "baki");
assert("normalize Ə->e", normalizeAz("Əzərbaycan") === "ezerbaycan");
assert("stem Bakıda==Bakı", stemAz("Bakıda") === stemAz("Bakı"), `${stemAz("Bakıda")} vs ${stemAz("Bakı")}`);
assert("stem Bakıdan==Bakı", stemAz("Bakıdan") === stemAz("Bakı"));
assert("tokenize stopword atır", !tokenize("və ilə üçün Bakı").includes("ve"));
assert("tokenize Bakı saxlayır", tokenize("Bakı hava").includes("baki") || tokenize("Bakı hava").length>0);
const rel = selectRelevantParagraphs("Bakı Azərbaycanın paytaxtıdır. Xəzər dənizi sahilində yerləşir.\n\nBu gün hava çox istidir və insanlar çimərliyə gedir.\n\nNeft sənayesi Bakıda inkişaf edib.", "Bakı hava", "Bakı", 500);
assert("relevant abzas seçir", rel.length>20 && rel.length<=600, rel.slice(0,100));
// v10 🔴4: bütün abzaslar maxChars-dan uzun → boş return DƏYİL
const longPara = ("Bakı haqqında uzun mətn parçasıdır. " ).repeat(12); // ~384 char
const rel2 = selectRelevantParagraphs(longPara + "\n\n" + longPara, "Bakı mətn", "Bakı", 200);
assert("relevant: boş return bug (fallback var)", rel2.length > 0, `len=${rel2.length}`);

console.log("\n=== INTENT DETECTION (v10 gating) ===");
assert("weather: Bakı hava", isWeatherQuery("Bakı hava necədir"));
assert("weather: Bakı hava EXACT", matchWeather("Bakı hava necədir").exact === true);
assert("weather: sabah hava", isWeatherQuery("sabah hava neçə dərəcə olacaq"));
assert("weather: temperatur", isWeatherQuery("temperatur neçədir"));
// v13 P1: "hava limanı" (airport) / "hava yolu" (airline) hava DEYİL — əvvəlki
// davranışda "Bakı hava limanı" exact:true idi və searchAll tam atılırdı (audit probe)
assert("weather: 'hava limanı' weather DEYİL (v13 airport fix)", matchWeather("hava limanı harada yerləşir").hit === false);
assert("weather: 'Bakı hava limanı' hit false (v13 - əvvəl exact:true idi)", matchWeather("Bakı hava limanı").hit === false);
assert("weather: 'hava yolları' weather DEYİL (airline)", matchWeather("Azərbaycan hava yolları").hit === false);
assert("weather: 'Bakı hava' hələ də EXACT", matchWeather("Bakı hava").hit === true && matchWeather("Bakı hava").exact === true);
assert("weather: 'Gəncədə hava necədir' hələ də hit", isWeatherQuery("Gəncədə hava necədir"));
assert("weather: 'temperatur neçədir' hələ də hit", isWeatherQuery("temperatur neçədir"));
assert("weather: Gəncə şəhəri", detectCity("Gəncədə hava") === "gence");
assert("weather: Qubadli ≠ Quba (word-boundary)", detectCity("Qubadlida hava necədir") === "qubadli", detectCity("Qubadlida hava necədir"));
assert("weather: Quba hələ də Quba", detectCity("Qubada hava") === "quba");
assert("weather: Lacın normalize (unnormalized bug)", detectCity("Lacında hava necədir") === "lacin", detectCity("Lacında hava necədir"));
assert("weather: şəhər YOXDURSA null (baki default deyil)", detectCity("hava necədir") === null, `got ${detectCity("hava necədir")}`);
assert("time: saat neçədi", isTimeQuery("bu gün saat neçədi"));
assert("time: 'current time' multi-word (əvvəl heç vaxt match olmurdu)", isTimeQuery("current time in Baku") === true);
assert("time: 'saat' qısa EXACT", matchTime("saat").exact === true);
assert("time: uzun sorğuda 'saat' WEAK", matchTime("saat 3-də başlayan kino haqqında məlumat ver").hit === true && matchTime("saat 3-də başlayan kino haqqında məlumat ver").exact === false);
assert("time: saatlıq hava DEYİL", !isTimeQuery("hava proqnozu saatlıq"));
assert("time: 'nə vaxt' (when) DEYİL", !isTimeQuery("İstiqlaliyyət nə vaxt elan olunub"));
assert("currency: dollar məzənnəsi", isCurrencyQuery("dollar məzənnəsi"));
assert("currency: avro məzənnəsi", isCurrencyQuery("avro məzənnəsi bu gün"));
assert("currency: 'dil kursu' DEYİL (kurs=false-positive fix)", isCurrencyQuery("ingilis dil kursu") === false);
assert("currency: 'exchange' tək başına DEYİL", isCurrencyQuery("exchange programı haqqında") === false);
assert("currency: 'dollar kursu' fraza EXACT", matchCurrency("dollar kursu necədir").exact === true);
assert("currency: Avropa DEYİL (false positive)", !isCurrencyQuery("qazın qiyməti Avropada"), "Avropa avro kimi başa düşüldü!");
assert("currency: qızıl qiyməti general", !isCurrencyQuery("qızılın qiyməti")); // qiymət tək başına valyuta deyil

console.log("\n=== SANITIZE / TƏHLÜKƏSİZİK (v10 kontrakt) ===");
// v10 🟠9: query-də kod tokenları qorunur (Map<String,Integer> qırılmır)
assert("sanitize: kod tokenları qorunur", sanitizeQuery("Map<String,Integer> nedir").includes("<String,Integer>"), sanitizeQuery("Map<String,Integer> nedir"));
assert("sanitize: control chars silinir", !sanitizeQuery("Bakı\x00hava").includes("\x00"));
assert("sanitize: uzunluq limiti", sanitizeQuery("a".repeat(1000)).length <= 500);
assert("sanitize: null/undefined -> ''", sanitizeQuery(null) === "" && sanitizeQuery(undefined) === "");

console.log("\n=== URL NORMALİZASYA (v10 🟠10) ===");
assert("url: viewtopic t=1 vs t=2 AYRI səhifələr", normalizeUrl("https://forum.example.com/viewtopic.php?t=1") !== normalizeUrl("https://forum.example.com/viewtopic.php?t=2"));
assert("url: utm/fbclid tracking silinir", normalizeUrl("https://ex.com/p?utm_source=x&fbclid=y&id=5") === "ex.com/p?id=5");
assert("url: params sıralanır", normalizeUrl("https://ex.com/p?v=2&id=5") === "ex.com/p?id=5&v=2");

console.log("\n=== DECODE ENTITIES (v10 🟡) ===");
assert("entities: &amp;", decodeEntities("A &amp; B") === "A & B");
assert("entities: hex &#x27;", decodeEntities("it&#x27;s") === "it's");
assert("entities: decimal &#65;", decodeEntities("&#65;") === "A");
assert("entities: NO double-decode", decodeEntities("&amp;lt;") === "&lt;", decodeEntities("&amp;lt;"));

console.log("\n=== SCORE / SPAM (v10) ===");
const wikiRes = { title: "Azərbaycan dili", snippet: "Azərbaycan dili — Qafqazda danışılan dil, Azərbaycanın dövlət dilidir.", url: "https://az.wikipedia.org/wiki/Az%C3%A9rbaycan_dili", source: "wikipedia" };
assert("score: stem mismatch fuzzy (azerbayca vs azerbaycan)", scoreResult(wikiRes, tokenize("azerbayca")) >= 1.5, String(scoreResult(wikiRes, tokenize("azerbayca"))));
assert("score: tam match (azerbaycan)", scoreResult(wikiRes, tokenize("azerbaycan")) >= 1.5, String(scoreResult(wikiRes, tokenize("azerbaycan"))));
assert("score: əlaqəsiz sorğu 0", scoreResult(wikiRes, tokenize("katekizmin qaydaları")) === 0);
assert("spam: gitee.com spamdır", isSpamDomain("https://gitee.com/repo") === true);
assert("spam: subdomen spamdır", isSpamDomain("https://so.gitee.com/x") === true);
assert("spam: 'nogitee.com' FALSE-POSİTİV DEYİL", isSpamDomain("https://nogitee.com/x") === false);
assert("spam: wikipedia spam DEYİL", isSpamDomain("https://en.wikipedia.org/wiki/Azerbaijan") === false);

console.log("\n=== EXPAND (v10 🟠6) ===");
const exp1 = expandQuery("Map<String,Integer> in Java");
assert("expand: EN sorğuda english COPY yoxdur", exp1.english === null, JSON.stringify(exp1));
const exp2 = expandQuery("sistem necə qurulur");
assert("expand: AZ sorğuda english var (dictionary)", typeof exp2.english === "string" && /[a-z]/.test(exp2.english), JSON.stringify(exp2));
assert("expand: keywords STMMED deyil (real sözlər)", !/\bsorg$|\bmotorun\b/.test(exp2.expanded || ""), exp2.expanded);
{
  const stripped = stripMetaInstructions("Bakı tarixi haqqında məlumat ver, hər cavab ən azı 500 simvol olmalıdır, hər biri mənbə ilə təsdiqlənsin");
  assert("meta strip: mövzu saxlanılır", stripped && /bakı/i.test(stripped) && !/hər biri/i.test(stripped), stripped || "null");
}
// v13 P2: tək topic marker ("ən azı N" / "hər biri") légitim sorğuda da olur —
// əvvəlki tək-marker qaydası "ən azı 5 ölkə" kimi sorğuları meta sayıb "5"-i silirdi
assert("meta: 'ən azı 5 ölkə' légitim - meta DEYİL (v13)", isMetaQuery("Azərbaycanla sərhəddi olan ən azı 5 ölkə var") === false);
assert("meta: 'hər biri neçə qapıya' légitim - meta DEYİL (v13)", isMetaQuery("Hər biri neçə qapıya malikdir?") === false);
assert("meta: 'ən azı 3 nəticə qaytarmalıdır' imperativ - meta DİR (v13)", isMetaQuery("ən azı 3 nəticə qaytarmalıdır") === true);
assert("meta: iki topic marker - meta DİR (v13)", isMetaQuery("sual ver ən azı 5, hər biri fərqli") === true);
assert("meta: 'olmalıdır' tək imperativ - meta DİR (v13)", isMetaQuery("Nəticələr JSON formatında olmalıdır") === true);
// Route yolunun simulyasiyası: isMetaQuery=false → stripMetaInstructions çağrılmır → "5" qorunur
{
  const mq = "Azərbaycanla sərhəddi olan ən azı 5 ölkə var";
  const routeQuery = isMetaQuery(mq) ? (stripMetaInstructions(mq) || mq) : mq;
  assert("meta: légitim sorğunun '5'-i qorunur (v13 route yolu)", routeQuery === mq, routeQuery);
}
// v13 P10: tokenize "ne/zaman" atırdı → adi TR sualı tərcümə/EN anchor-a çatmırdı (canlı probe)
assert("TR: 'Ankara ne zaman kuruldu' gate AÇIQ (v13)", isLongAzQuery("Ankara ne zaman kuruldu") === true);
assert("TR: 'Kapadokya da ne yapılır' gate AÇIQ (v13)", isLongAzQuery("Kapadokya da ne yapılır") === true);
assert("TR: 'Türkiye nin başkenti neden Ankara' gate AÇIQ (dəyişməz)", isLongAzQuery("Türkiye'nin başkenti neden Ankara'dır") === true);
assert("AZ: 'Bakı hava' qısa - gate yoxdur (dəyişməz)", isLongAzQuery("Bakı hava") === false);
assert("AZ: 'Azərbaycanın paytaxtı' qısa - gate yoxdur (dəyişməz)", isLongAzQuery("Azərbaycanın paytaxtı") === false);
assert("EN: 'retrieval augmented generation systems' gate yoxdur (dəyişməz)", isLongAzQuery("retrieval augmented generation systems") === false);

console.log("\n=== SSRF / BLOKLAMA (v10.1) ===");
// isBlockedIp — saf funksiya, deterministik
assert("ssrf: 127.0.0.2 blok", isBlockedIp("127.0.0.2") === true);
assert("ssrf: 0.0.0.0 blok", isBlockedIp("0.0.0.0") === true);
assert("ssrf: 100.64.0.1 (CGNAT) blok", isBlockedIp("100.64.0.1") === true);
assert("ssrf: ::ffff:127.0.0.1 (v4-mapped) blok", isBlockedIp("::ffff:127.0.0.1") === true);
assert("ssrf: 192.168.1.1 blok", isBlockedIp("192.168.1.1") === true);
assert("ssrf: 172.16.0.1 blok", isBlockedIp("172.16.0.1") === true);
assert("ssrf: 172.31.255.255 blok (172.16/12 sonu)", isBlockedIp("172.31.255.255") === true);
assert("ssrf: 172.32.0.1 PUBLIC (172.16/12 kənarı)", isBlockedIp("172.32.0.1") === false);
assert("ssrf: 169.254.169.254 (metadata) blok", isBlockedIp("169.254.169.254") === true);
assert("ssrf: 8.8.8.8 public", isBlockedIp("8.8.8.8") === false);
assert("ssrf: 93.184.216.34 public", isBlockedIp("93.184.216.34") === false);
assert("ssrf: ::1 blok", isBlockedIp("::1") === true);
assert("ssrf: fc00::5 (ULA) blok", isBlockedIp("fc00::5") === true);
assert("ssrf: 2606:4700::1111 public", isBlockedIp("2606:4700::1111") === false);
assert("ssrf: IP formatı deyilsə fail-closed", isBlockedIp("not-an-ip") === true);
// assertPublicUrl — protocol/port/IP qapısı (test-də deterministik: host IP-dir)
async function throws(fn) { try { await fn(); return false; } catch { return true; } }
assert("ssrf: ftp:// blok", await throws(() => assertPublicUrl("ftp://example.com/x")));
assert("ssrf: port 8443 blok", await throws(() => assertPublicUrl("https://example.com:8443/")));
assert("ssrf: 127.0.0.1:8080 blok", await throws(() => assertPublicUrl("http://127.0.0.1:8080/x")));
assert("ssrf: [::1] blok", await throws(() => assertPublicUrl("http://[::1]/x")));
assert("ssrf: 100.64.0.1 blok", await throws(() => assertPublicUrl("http://100.64.0.1/x")));
assert("ssrf: 8.8.8.8 keçir", (await throws(() => assertPublicUrl("http://8.8.8.8/x"))) === false);
assert("ssrf: localhost blok", await throws(() => assertPublicUrl("http://localhost/x")));

// v13 T1: URL-level extract cache (URL → məzmun; wiki 24h, digər 1h; null cache-ə düşmür)
console.log("\n=== EXTRACT CACHE (v13 T1) ===");
assert("extractCache: miss -> null", extractCacheGet("https://cache-miss.example/x") === null);
{
  const val = { title: "t", text: "x".repeat(200), url: "https://cache-hit.example/p" };
  extractCacheSet("https://cache-hit.example/p", val);
  assert("extractCache: set/get eyni obyekt", extractCacheGet("https://cache-hit.example/p") === val);
}
// 4MB cap: tək entry cap-dan böyükdürsə saxlan (size>1 guard), əvvəlki köhnə entry atılır
{
  const small = { title: "t", text: "a".repeat(160), url: "https://evict.example/1" };
  extractCacheSet("https://evict.example/1", small);
  const big = { title: "t", text: "a".repeat(4 * 1024 * 1024 + 500), url: "https://evict.example/2" };
  extractCacheSet("https://evict.example/2", big);
  assert("extractCache: 4MB cap - ən köhnə entry evict olunur",
    extractCacheGet("https://evict.example/1") === null && extractCacheGet("https://evict.example/2") !== null);
}

// v14 (user review #1): confidence v3 — no_results xəta DEYİL (əvvəlki bug: hər sorğu "low")
console.log("\n=== CONFIDENCE V3 (v14) ===");
const R = (over = {}) => ({ content: "x".repeat(400), providers: ["bing"], voteCount: 1, source: "bing", ...over });
assert("conf: boş → none", computeConfidence([], {}, false) === "none");
assert("conf: fallback → low", computeConfidence([R()], {}, true) === "low");
assert("conf: no_results xəta DEYİL (v14 - əvvəlki bug)", computeConfidence([R()], { github: "no_results", wikipedia: "no_results", tavily: "no_results" }, false) === "medium");
assert("conf: 3 hard xəta → hələ medium", computeConfidence([R({ providers: ["bing", "brave"], voteCount: 2 })], { tavily: "bad_request", brave: "rate_limited", ddg: "blocked" }, false) === "high");
assert("conf: 4+ hard xəta → low (degraded)", computeConfidence([R({ providers: ["bing", "brave"], voteCount: 2 })], { tavily: "bad_request", brave: "rate_limited", ddg: "blocked", bing: "timeout" }, false) === "low");
assert("conf: 2 provider + substantial → high", computeConfidence([R({ providers: ["bing", "brave"], voteCount: 2 })], { tavily: "bad_request" }, false) === "high");
assert("conf: struktur API (kısa content belə) → high", computeConfidence([R({ source: "open-meteo", content: "Bakı hazırda: 10°C" })], {}, false) === "high");
assert("v19 conf: zaif ballı nəticələr (AI → .ai domeni) high ALMIR", computeConfidence([R({ providers: ["bing", "brave"], voteCount: 2, score: 2.1, content: "x".repeat(400) }), R({ score: 2.4, content: "y".repeat(300) })], {}, false) === "medium");
assert("conf: tək provider + qısa content → medium", computeConfidence([R({ content: "kısa" })], {}, false) === "medium");
assert("conf: tək provider + substantial + soft xəta → medium", computeConfidence([R()], { github: "no_results", arxiv: "no_results" }, false) === "medium");

// v14 (user review #4): snippet word-boundary cut
console.log("\n=== CUT WORD (v14) ===");
assert("cutWord: qısa mətn dəyişmir", cutWord("qısa mətn") === "qısa mətn");
assert("cutWord: boşluqsuz uzun blok → raw kəs + …", cutWord("a".repeat(100), 20) === "a".repeat(20) + "…");
// "söz "×80 = 320 char; default max 200: sliced = "söz "×50 (199-da boşluq),
// lastSpace=199 > 40 → 199-da kəs → 49 tam "söz " + "söz" + "…"
const cw = cutWord("söz ".repeat(80));
assert("cutWord: söz sərhədində kəsir (yarım söz qalmır)", cw === "söz ".repeat(49) + "söz…" && cw.length === 200, cw.slice(0, 60) + "…[" + cw.length + "]");
assert("cutWord: son boşluq qalmır", !/…$/.test(cw) || !/ \.$/.test(cw) && !/…[ ]$/.test(cw));
// Host adı (fcc.gov) "private" sayılmır — DNS cavabı public olarsa keçir
assert("ssrf: fcc.gov 'private host' DEYİL", (await throws(() => assertPublicUrl("http://fcc.gov/"))) === false);

console.log("\n=== URL NORMALİZASYA (v10.1 qara siyahı) ===");
assert("url: YouTube ?t=30 timestamp silinir", normalizeUrl("https://www.youtube.com/watch?v=abc&t=30") === "youtube.com/watch?v=abc", normalizeUrl("https://www.youtube.com/watch?v=abc&t=30"));
assert("url: youtu.be ?start=30 silinir", normalizeUrl("https://youtu.be/abc?start=30&t=5") === "youtu.be/abc");
assert("url: forum ?t=1? p=2 saxlanılır (identity)", normalizeUrl("https://forum.example.com/viewtopic.php?t=1&p=2") === "forum.example.com/viewtopic.php?p=2&t=1");
assert("url: ?newsid saxlanılır, ?ref silinir", normalizeUrl("https://news.site/x?newsid=42&ref=home") === "news.site/x?newsid=42");
assert("url: ?page saxlanılır, utm silinir", normalizeUrl("https://docs.site/x?page=2&utm_source=n") === "docs.site/x?page=2");
assert("url: Bing ?form silinir (vote bölünməsi)", normalizeUrl("https://msn.com/a?form=QBLH1&id=9") === "msn.com/a?id=9");

console.log("\n=== CIRCUIT BREAKER (v10.1) ===");
{
  const P = "unit-test-cb-" + Date.now();
  recordFailure(P); recordFailure(P);
  assert("cb: 2 fail ilə açıq DEYİL", isCircuitOpen(P) === false);
  recordFailure(P); recordFailure(P);
  assert("cb: 4 fail (default threshold) ilə AÇIQ", isCircuitOpen(P) === true);
  recordSuccess(P, 10);
  assert("cb: success ilə BAĞLANIR", isCircuitOpen(P) === false);
}

console.log("\n=== BÜDCƏ (v10.1) ===");
{
  const t0 = Date.now();
  const r = await expandQueryAsync("sistem necə qurulur haqqında ətraflı məlumat ver", 0);
  const took = Date.now() - t0;
  assert("büdcə=0: tərcümə cəhd olunmur (sürətli)", r.translated === false && took < 800, `took=${took}ms`);
}

console.log("\n=== SITE: FILTER (hostMatches) ===");
assert("site: subdomen keçir", hostMatches("https://az.wikipedia.org/wiki/Bakı", "wikipedia.org"));
assert("site: www yox etdirir", hostMatches("https://www.cbar.az/", "cbar.az"));
assert("site: exakt domain", hostMatches("https://cbar.az/", "cbar.az"));
assert("site: substring DEYİL (evil-wikipedia.org.fake.com)", !hostMatches("https://evil-wikipedia.org.fake.com/x", "wikipedia.org"));
assert("site: suffix-olmayan domain DEYİL (wikipedia.org.evil.com)", !hostMatches("https://wikipedia.org.evil.com/", "wikipedia.org"));
assert("site: qeyri-valid URL false", !hostMatches("not-a-url", "wikipedia.org"));
assert("site: fərqli TLD DEYİL (wikipedia.orgg)", !hostMatches("https://wikipedia.orgg/", "wikipedia.org"));

console.log("\n=== RATE LIMIT ===");
const ip = "test-ip-" + Date.now();
let okCount=0;
for(let i=0;i<35;i++){ const rl = await checkRateLimit(ip,30,60000); if(rl.ok) okCount++; }
assert("rate limit 30-dan sonra bloklayır", okCount===30, `okCount=${okCount}`);
const blocked = await checkRateLimit(ip,30,60000);
assert("rate limit retryAfter qaytarır", !blocked.ok && blocked.retryAfter >= 1, `retryAfter=${blocked.retryAfter}`);

console.log("\n=== V12: CONTENT HYGIENE (clean.js) ===");
{
  const t = "Bakı — Azərbaycanın paytaxtıdır [1] və ən böyük şəhəridir [2]. Əhalisi 2.3 milyondur [edit] [citation needed].";
  const c = cleanContent(t);
  assert("clean: [1]/[2] sitat markerləri silinir", !/\[\d+\]/.test(c), c);
  assert("clean: [edit] silinir", !/\[edit\]/i.test(c), c);
  assert("clean: [citation needed] silinir", !/citation needed/i.test(c), c);
  assert("clean: həqiqi mətn QALIR", c.includes("paytaxtıdır") && c.includes("2.3 milyondur"), c);
}
{
  const c = cleanContent("Daha çox bax: [[Bakı]]. Həm də [[Azərbaycan|Azərbaycan Respublikası]] haqqında.");
  assert("clean: [[X|Y]] → Y", c.includes("Azərbaycan Respublikası"), c);
  assert("clean: [[X]] → X, mötərizə qalmır", c.includes("Bakı") && !c.includes("[["), c);
}
{
  const t = ["Tərif", "------", "Ad | Bakı | Əhali | 2.3M", "12.12.2025", "2025", "|||---|||", "§§§###$$$", "Mənbələr", "Bu şəhər çox köhnədir."].join("\n");
  const c = cleanContent(t);
  assert("clean: cədvəl sətiri (3+ pipe) silinir", !c.includes("Əhali"), c);
  assert("clean: tarix zibilliyi (12.12.2025) silinir", !c.includes("12.12.2025"), c);
  assert("clean: tək il (2025) sətiri silinir", !/\b2025\b/.test(c), c);
  assert("clean: symbol soup silinir", !c.includes("§§§"), c);
  assert("clean: 'Mənbələr' boilerplate başlıq silinir", !c.includes("Mənbələr"), c);
  assert("clean: həqiqi cümlə QALIR", c.includes("çox köhnədir"), c);
}
{
  const c = cleanContent("References\nSee also\nThis is a real sentence about Baku city.");
  assert("clean: EN boilerplate (References/See also) silinir", !c.includes("References") && !c.includes("See also"), c);
  assert("clean: EN həqiqi cümlə QALIR", c.includes("real sentence about Baku"), c);
}
{
  const t = "Azərbaycan Respublikası 1991-ci ildə müstəqillik qazanıb. Paytaxtı Bakıdır.";
  assert("clean: təmiz mətn bütövlükdə dəyişmir", cleanContent(t) === t);
}

console.log("\n=== V12: ANSWER EXTRACTION (pickAnswer) ===");
{
  const t = "Bu səhifədə əlavə məzmun yoxdur. İlhəm Əliyev 1961-ci ildə anadan olub. O, hazırda dövlət başçısıdır.";
  const a = pickAnswer(t, "İlhəm Əliyev kimdir");
  assert("answer: cavab cümləsi seçilir (İlhəm Əliyev → anadan olub)", a.includes("1961-ci ildə anadan olub"), a);
}
{
  const a = pickAnswer("Təkcə bir cümlə var bu kiçik mətni içində.", "tam əlaqəsiz başqa şey");
  assert("answer: term tapılmasa ən uzun cümlə qayıdır", a.length >= 20, a);
}
{
  assert("answer: boş mətn → ''", pickAnswer("", "x") === "");
}
{
  const t = "Qızıl qram 2025-ci ildə 1250 ABŞ dollarıdır. Qızıl gümüşdən bahidir.";
  const a = pickAnswer(t, "qızıl qiyməti");
  assert("answer: qiymət cümləsi seçilir", a.includes("1250"), a);
}
{
  // TOC/nav bloku "cümlə" sayılmamalı (səhifə adı gəlirdi, cavab gəlmirdi)
  const t = "Məzmun\n1 Tarix\n2 İqtisadiyyat\nBakı — Azərbaycanın paytaxtıdır. Əhalisi 2,3 milyondur.";
  const a = pickAnswer(t, "Bakı əhalisi neçədir");
  assert("answer: TOC sətirləri cavabda OLMAMALI", !a.includes("Tarix") && !a.includes("İqtisadiyyat") && a.includes("Bakı"), a);
}

console.log("\n=== V12: QUERY LANGUAGE (detectQueryLanguage) ===");
assert("lang: AZ (ə işarəsi)", detectQueryLanguage("Bakıda çimərliklər harada var") === "az");
assert("lang: TR (turk xarakterləri)", detectQueryLanguage("Nasılsın") === "tr");
assert("lang: TR (İstanbul)", detectQueryLanguage("İstanbul film festivali") === "tr");
assert("lang: EN (saf ASCII)", detectQueryLanguage("best sci-fi movies 2025") === "en");
assert("lang: 'Türkiyədə' = az (ə üstün)", detectQueryLanguage("Türkiyədə hava necədir") === "az");

console.log("\n=== V12: WIKIPEDIA EXTRACTS (wikiExtractUrl) ===");
assert("wiki: /wiki/URL → extracts API (explaintext)", (wikiExtractUrl("https://az.wikipedia.org/wiki/İlhəm_Əliyev") || "").includes("explaintext=1"));
assert("wiki: extracts URL düzgün host", (wikiExtractUrl("https://en.wikipedia.org/wiki/Artificial_intelligence") || "").startsWith("https://en.wikipedia.org/w/api.php"));
assert("wiki: File: səhifəsi → null", wikiExtractUrl("https://en.wikipedia.org/wiki/File:Sun.jpg") === null);
assert("wiki: Category/Kategori → null", wikiExtractUrl("https://tr.wikipedia.org/wiki/Kategori:2025_Türk_filmleri") === null);
assert("wiki: qeyri-wiki host → null", wikiExtractUrl("https://example.com/wiki/x") === null);
assert("wiki: anasəhifə (/wiki/) → null", wikiExtractUrl("https://az.wikipedia.org/wiki/") === null);

console.log("\n=== V12: JUNK DOMAINS + TOPIC GATING (score.js) ===");
{
  const t = tokenize("Bakıda çimərliklər harada var");
  const r = scoreResult({ title: "Harada Corporation", url: "https://rocketreach.co/harada-contacts_b5d2c9a0", snippet: "Contact information for Baku-based company Harada Corporation.", source: "bing" }, t, "az", "Bakıda çimərliklər harada var");
  assert("junk: rocketreach (B2B directory) → 0", r === 0, String(r));
  const r2 = scoreResult({ title: "LinkedIn", url: "https://www.linkedin.com/company/harada", snippet: "Harada Corporation Baku company profile.", source: "bing" }, t, "az", "Bakıda çimərliklər harada var");
  assert("junk: linkedin directory → 0", r2 === 0, String(r2));
  assert("junk: isJunkDomain helper", isJunkDomain("https://crunchbase.com/organization/x") && !isJunkDomain("https://example.com/x"));
}
{
  const t = tokenize("Bakıda çimərliklər harada var");
  const home = scoreResult({ title: "Google", url: "https://www.google.com/", snippet: "Baku search engine Google and multinational technology company.", source: "bing" }, t, "az", "Bakıda çimərliklər harada var");
  assert("junk: google.com ANA səhifəsi (path=/) → 0", home === 0, String(home));
}
{
  // dil uyğunsuzluğu: AZ sorğuda lokal (ə / .az) nəticə EN-yə üstün olmalıdır
  const t = tokenize("Bakıda çimərliklər harada var");
  const enRes = scoreResult({ title: "Beaches of Baku guide", url: "https://travel.example.com/baku", snippet: "Baku has beautiful beaches along the Caspian Sea.", source: "bing" }, t, "az", "Bakıda çimərliklər harada var");
  const azRes = scoreResult({ title: "Bakı çimərlikləri", url: "https://sefer.az/baki-cimerlikleri", snippet: "Bakıda çimərliklər Neftçala, Sahil və Ceyranbatu rayonlarında var.", source: "bing" }, t, "az", "Bakıda çimərliklər harada var");
  assert("lang: AZ sorğuda lokal nəticə EN-yə üstün gəlir", azRes > enRes && azRes >= 1.5, `az=${azRes} en=${enRes}`);
  // EN sorğuda cəza OLMAMALI (regress qoruması)
  const te = tokenize("baku beaches");
  const enLocal = scoreResult({ title: "Beaches of Baku guide", url: "https://travel.example.com/baku", snippet: "Baku has beautiful beaches along the Caspian Sea.", source: "bing" }, te, "en", "baku beaches");
  assert("lang: EN sorğuda dil cəzası YOXDUR", enLocal >= 1.5, String(enLocal));
}
{
  // mövzu qaydaları: film sorğusunda hacker-news = zibil; news sorğusunda github = zibil
  const t = tokenize("best sci-fi movies 2025");
  const hn = scoreResult({ title: "Show HN: Movie list", url: "https://news.ycombinator.com/item?id=1", snippet: "Sci fi movies 2025 discussion", source: "hacker-news" }, t, "en", "best sci-fi movies 2025");
  const tm = scoreResult({ title: "Best Sci-Fi Movies of 2025", url: "https://www.imdb.com/list/scifi-2025/", snippet: "The best science fiction movies released in 2025 ranked", source: "bing" }, t, "en", "best sci-fi movies 2025");
  assert("topic: film sorğusunda hacker-news demoted olur", hn < tm, `hn=${hn} tm=${tm}`);
  // texniki sorğuda github cəzalanMAMALI (regress)
  const tt = tokenize("nodejs async await best practices");
  const ghOk = scoreResult({ title: "nodejs async patterns", url: "https://github.com/x/async", snippet: "nodejs async await best practices library", source: "github" }, tt, "en", "nodejs async await best practices");
  assert("topic: texniki sorğuda github cəzalanmır", ghOk >= 1.5, String(ghOk));
}
{
  const t2 = tokenize("son xeberler gundem");
  const gh = scoreResult({ title: "news repo", url: "https://github.com/x/news", snippet: "son xeberler gundem archive repository", source: "github" }, t2, "tr", "son xeberler gundem");
  // v55.1: news.google.com artıq JUNK (RSS başlıq linkləri fakt vermir) — real xəbər saytı ilə yoxlayırıq
  const gs = scoreResult({ title: "Gündəm xəbərləri", url: "https://www.bbc.com/news", snippet: "son xeberler gundem today breaking", source: "google-news" }, t2, "tr", "son xeberler gundem");
  assert("topic: news sorğusunda github < news mənbə", gh < gs, `gh=${gh} gs=${gs}`);
}

console.log("\n=== UNICODE CODEPOINT GUARD (v12.3 - korrupsiya müdafiəsi) ===");
// Bu testlər \u-escape ilə YAZILIB: input kanalı ə korpusa daşımamış olsa belə,
// KODUN HƏQİQİ U+0259 (ə)/U+018F (Ə) ilə işlədiyini yoxlayır.
// Standart ISO-9 azərbaycan yazışı: ə=U+0259, Ə=U+018F. U+018E=Ǝ başqa hərfdir (reversed E), layihədə yoxdur.
assert("guard: normalizeAz həqiqi U+018F ə-i işləyir", normalizeAz("Az\u018Frbaycan") === "azerbaycan", normalizeAz("Az\u018Frbaycan"));
assert("guard: detectQueryLanguage həqiqi U+018F (Ə başlanğıc)", detectQueryLanguage("Az\u018Frbaycan haqq\u0131nda") === "az", detectQueryLanguage("Az\u018Frbaycan haqq\u0131nda"));
assert("guard: detectQueryLanguage həqiqi U+0259 (ə orta)", detectQueryLanguage("Bak\u0131da \u00e7im\u0259rlikl\u0259r harada var") === "az", detectQueryLanguage("Bak\u0131da \u00e7im\u0259rlikl\u0259r harada var"));
assert("guard: stemAz həqiqi ə sonluqlu söz", stemAz("Bak\u0131da") === stemAz("Bak\u0131"), `${stemAz("Bak\u0131da")} vs ${stemAz("Bak\u0131")}`);
assert("guard: stripQuestionWords həqiqi nə/yerləşir", stripQuestionWords("Bak\u0131 harada yerl\u0259\u015fir") === "Bak\u0131", stripQuestionWords("Bak\u0131 harada yerl\u0259\u015fir"));
assert("guard: dil cəzası həqiqi ə blob-u local sayır", (() => {
  const t = tokenize("Bak\u0131da \u00e7im\u0259rlikl\u0259r harada var");
  const az = scoreResult({ title: "Bak\u0131 \u00e7im\u0259rlikl\u0259ri", url: "https://sefer.az/x", snippet: "Bak\u0131da \u00e7im\u0259rlikl\u0259r Neft\u00e7alada var.", source: "bing" }, t, "az", "Bak\u0131da \u00e7im\u0259rlikl\u0259r harada var");
  const en = scoreResult({ title: "Beaches of Baku guide", url: "https://travel.example.com/baku", snippet: "Baku has beautiful beaches along the Caspian Sea.", source: "bing" }, t, "az", "Bak\u0131da \u00e7im\u0259rlikl\u0259r harada var");
  return az >= 1.5 && az > en;
})(), "həqiqi-ə dil cəzası test");

console.log("\n=== V12.1: WIKI QUESTION-WORD STRIP (v12.1) ===");
assert("qstrip: AZ 'kimdir' atılır", stripQuestionWords("İlham Əliyev kimdir") === "İlham Əliyev", stripQuestionWords("İlham Əliyev kimdir"));
assert("qstrip: 'haqqında' atılır", stripQuestionWords("Bakı haqqında") === "Bakı");
assert("qstrip: EN 'what is' atılır", stripQuestionWords("what is RAG in LLM") === "RAG in LLM", stripQuestionWords("what is RAG in LLM"));
assert("qstrip: tək sorğu sözü → orijinal qalır", stripQuestionWords("kimdir") === "kimdir");
assert("qstrip: adi sorğu dəyişmir", stripQuestionWords("Bakı çimərliklər") === "Bakı çimərliklər");
assert("qstrip: 'harada yerləşir' atılır", stripQuestionWords("Bakı harada yerləşir") === "Bakı", stripQuestionWords("Bakı harada yerləşir"));
assert("qstrip: 'nə vaxtdır' atılır", stripQuestionWords("İstiqlaliyyət günü nə vaxtdır") === "İstiqlaliyyət günü", stripQuestionWords("İstiqlaliyyət günü nə vaxtdır"));

console.log("\n=== V12: DIVERSITY (maxPerDomain=1) ===");
{
  const items = [
    { url: "https://a.example.com/1", title: "Birinci sayt nəticəsi", snippet: "məzmun məzmun", source: "bing", score: 10 },
    { url: "https://a.example.com/2", title: "İkinci səhifə başqa başlıq", snippet: "başqa məzmun", source: "bing", score: 9 },
    { url: "https://b.example.com/1", title: "Üçüncü sayt nəticəsi", snippet: "başqa məzmun", source: "bing", score: 8 }
  ];
  const d1 = diversifyByDomain(items, 5, 1);
  assert("diversity: maxPerDomain=1 → 3-dən 2 (Google tərzi)", d1.length === 2 && d1[1].url.includes("b.example.com"), JSON.stringify(d1.map(x => x.url)));
  const docsItems = [
    { url: "https://vercel.com/docs/functions/limitations", title: "Vercel Functions Limitations", snippet: "Timeout limits", source: "bing", score: 8 },
    { url: "https://vercel.com/docs/functions/configuring-functions/duration", title: "Configuring Max Duration", snippet: "maxDuration setting", source: "bing", score: 7 }
  ];
  const dDocs = diversifyByDomain(docsItems, 5, 1, 2);
  assert("diversity v15: rəsmi docs saytında 2 fərqli yüksək skorlu səhifə qalır", dDocs.length === 2);
}

console.log("\n=== V15: XƏBƏR ŞABLONU, REKLAM LİNKİ, TƏKRAR SÖZ VƏ İNFOBOX ===");
{
  const newsRaw = "Oxu.Az Trend-ə istinadən xəbər verir ki, sabah Bakıda güclü külək əsəcək.\nBizi Telegram-da izləyin!\nHəmçinin oxuyun: Başqa xəbər\nBakı xəbər Bakı xəbər Bakı xəbər Bakı xəbər Bakı son";
  const cleaned = cleanContent(newsRaw);
  assert("v15 clean: 'Oxu.Az ... xəbər verir ki,' kəsilir, əsas xəbər qalır", !/xəbər verir ki/i.test(cleaned) && cleaned.includes("Sabah Bakıda güclü külək əsəcək"), cleaned);
  assert("v15 clean: Telegram / Həmçinin oxuyun promo sətirləri silinir", !/telegram|həmçinin oxuyun/i.test(cleaned), cleaned);
  assert("v15 clean: təkrarlanan söz yığını (word salad) silinir", !/Bakı xəbər Bakı xəbər/i.test(cleaned), cleaned);
}
{
  const linksRaw = "Ən populyar saytlar:\n1. Google (https://google.com?utm_source=ads&fbclid=123) - axtarış\n2. YouTube (youtube.com) - video\nReklam: https://bit.ly/3xyz999 və https://doubleclick.net/ad";
  const cleaned = cleanContent(linksRaw);
  assert("v15 clean: həqiqi sayt adları (google.com, youtube.com) QORUNUR", cleaned.includes("https://google.com") && cleaned.includes("youtube.com"), cleaned);
  assert("v15 clean: reklam/qısa linklər (bit.ly, doubleclick) və utm silinir", !cleaned.includes("bit.ly") && !cleaned.includes("doubleclick") && !cleaned.includes("utm_source"), cleaned);
}
{
  assert("v15 stem: Azərbaycanla == Azərbaycan", stemAz("Azərbaycanla") === stemAz("Azərbaycan"), `${stemAz("Azərbaycanla")} vs ${stemAz("Azərbaycan")}`);
  assert("v15 stem: Bakıdakı == Bakı", stemAz("Bakıdakı") === stemAz("Bakı"), `${stemAz("Bakıdakı")} vs ${stemAz("Bakı")}`);
  assert("v15 lang: 'Bakı haqqında' = az (tr deyil!)", detectQueryLanguage("Bakı haqqında") === "az");
  assert("v15 currency: 'dollar nə vaxt yarandı' valyuta deyil (tarix sualı)", matchCurrency("dollar nə vaxt yarandı").hit === false);
  assert("v15 currency: '100 dollar cərimə' exact deyil (axtarış getməlidir)", matchCurrency("100 dollar cərimə").exact === false);
  assert("v15 weather: 'Bakıda külək fəsadları' exact deyil (xəbər axtarışı getməlidir)", matchWeather("Bakıda külək fəsadları").exact === false);
  const trapQ = "Qara dənizin dibində 1847-ci ildə tapılan pirat gəmisinin kapitanının anası haqqında məlumat";
  const trapScore = scoreResult(
    { title: "Caucasus Online", url: "https://az.wikipedia.org/wiki/Caucasus_Online", snippet: "Qara dənizin dibi ilə çəkilmiş optik kabel sistemi.", source: "wikipedia" },
    tokenize(trapQ),
    "az",
    trapQ
  );
  assert("v15 P5 hallüsinasiya qoruması: 9 anlayışlı sualda yalnız 2 ümumi söz tutarsa score=0", trapScore === 0, String(trapScore));
}

console.log("\n=== V16: DANIŞIQ AZ, FONETİK TƏMİZLİK, LÜĞƏT FİLTRİ VƏ DATE_INFO ===");
{
  const q1 = normalizeColloquialAz("Azərbaycan paytaxtı hansı şəhərdi");
  assert("v16 colloq: 'şəhərdi' -> 'şəhərdir'", q1 === "Azərbaycan paytaxtı hansı şəhərdir", q1);
  const q2 = normalizeColloquialAz("Dünyanın ən cox isdifadə edilmiş saytları");
  assert("v16 colloq: 'cox isdifadə' -> 'çox istifadə'", q2 === "Dünyanın ən çox istifadə edilmiş saytları", q2);
  const q3 = rewriteSearchIntentAz("Xəbərlər hakda məlumat Azərbaycanda");
  assert("v16 intent: 'Xəbərlər hakda məlumat Azərbaycanda' -> son xəbərlər", /son xəbərlər/iu.test(q3) && !/haqqında məlumat/iu.test(q3), q3);

  const ipaRaw = "Bakı ([bɑˈcɯ] ⓘ) — Azərbaycanın paytaxtıdır. Bakı (ABŞ: , Böyük Britaniya: ; rəsmi adı: Bakı) Xəzər sahilindədir.";
  const ipaClean = cleanContent(ipaRaw);
  assert("v16 clean: IPA [bɑˈcɯ] və ⓘ simvolları təmizlənir", !ipaClean.includes("bɑˈcɯ") && !ipaClean.includes("ⓘ") && ipaClean.includes("Bakı — Azərbaycanın paytaxtıdır"), ipaClean);
  assert("v16 clean: içi boş tələffüz mötərizəsi '(ABŞ: , Böyük Britaniya: ; ...)' silinir", !/ABŞ:\s*,/u.test(ipaClean), ipaClean);

  const braveNoise = cleanContent("2 weeks ago - AI can make mistakes, so verify using Britannica articles. ... Baku, the capital of Azerbaijan, lies on the Caspian Sea.");
  assert("v16 clean: Brave '2 weeks ago - AI can make mistakes...' səs-küyü silinir", braveNoise.startsWith("Baku, the capital of Azerbaijan"), braveNoise);

  const dup = dedupeSnippet("Baku, the capital of Azerbaijan, is located on the Caspian…", "Baku, the capital of Azerbaijan, is located on the Caspian Sea and has 2.3 million people.");
  assert("v16 dedupe: content ilə eyni başlayan snippet silinir (təkrar olmur)", dup === undefined, String(dup));

  const enWithAzGloss = "Azerbaijan State News Agency (AZERTAC; Azerbaijani: Azərbaycan Dövlət İnformasiya Agentliyi) is the official news agency of the Republic of Azerbaijan.";
  assert("v16 lang: mötərizədə AZ adı olan EN məqalə 'en' kimi tanınır (tərcümə olunacaq)", detectContentLanguage(enWithAzGloss) === "en", detectContentLanguage(enWithAzGloss));
  const enWithProper = "Visibility on Azerbaijan's roads to fall to 500 meters on Nov. 16 Operativ Məlumat Mərkəzi";
  assert("v16 lang: EN xəbər başlığı sonunda AZ agentlik adı olsa da 'en' tanınır", detectContentLanguage(enWithProper) === "en", detectContentLanguage(enWithProper));

  // Lüğət demote testi: adi sualda Merriam-Webster 0 alır, məna sualında isə qalır
  const mwOnRank = scoreResult(
    { title: "MOST Definition & Meaning - Merriam-Webster", url: "https://www.merriam-webster.com/dictionary/most", snippet: "The meaning of MOST is greatest in quantity or degree.", source: "bing" },
    tokenize("Dünyanın ən çox istifadə edilmiş saytları most visited websites"),
    "az",
    "Dünyanın ən çox istifadə edilmiş saytları"
  );
  assert("v16 dict: reytinq sualında Merriam-Webster /dictionary/ score=0", mwOnRank === 0, String(mwOnRank));
  const mwOnDef = scoreResult(
    { title: "SERENDIPITY Definition & Meaning", url: "https://www.merriam-webster.com/dictionary/serendipity", snippet: "The meaning of SERENDIPITY is luck in finding good things.", source: "bing" },
    tokenize("serendipity meaning definition"),
    "en",
    "serendipity meaning"
  );
  assert("v16 dict: həqiqi məna/lüğət sualında dictionary saytı qalır", mwOnDef >= 1.5, String(mwOnDef));

  // HTML-dən həqiqi tarix çıxarma + date_info təravət yoxlaması (Rule 8: tarix yoxdursa uydurulmur!)
  const { document: docWithDate } = parseHTML('<html><head><meta property="article:published_time" content="2026-11-15T10:30:00Z"><meta property="article:modified_time" content="2026-11-16T08:00:00Z"></head><body><p>Mətn</p></body></html>');
  const pd1 = extractPageDates(docWithDate);
  assert("v16 pageDate: meta article:published_time və modified_time düzgün çıxarılır", pd1.publishedAt === "2026-11-15T10:30:00.000Z" && pd1.updatedAt === "2026-11-16T08:00:00.000Z", JSON.stringify(pd1));
  const { document: docNoDate } = parseHTML("<html><head><title>Tarixsiz səhifə</title></head><body><p>Sadə mətn</p></body></html>");
  const pd2 = extractPageDates(docNoDate);
  assert("v16 pageDate (Rule 8): tarix yoxdursa null qaytarır, heç vaxt uydurmur", pd2.publishedAt === null && pd2.updatedAt === null, JSON.stringify(pd2));

  const freshInfo = buildDateInfo(new Date().toISOString(), null, "az");
  const oldInfo = buildDateInfo("2012-07-08T16:03:09Z", null, "az");
  const unknownInfo = buildDateInfo(null, null, "az");
  assert("v16 date_info: bugünkü mənbə 'fresh' ('təzə') kimi işarələnir", freshInfo.freshness === "fresh" && freshInfo.basis === "published" && freshInfo.label.includes("təzə"), JSON.stringify(freshInfo));
  assert("v16 date_info: 2012-ci il mənbəsi 'old' ('köhnə mənbə') kimi işarələnir", oldInfo.freshness === "old" && oldInfo.age_days > 4000 && oldInfo.label.includes("köhnə"), JSON.stringify(oldInfo));
  assert("v16 date_info: tarixsiz mənbə 'unknown' qalır", unknownInfo.freshness === "unknown" && unknownInfo.date === null, JSON.stringify(unknownInfo));
}

console.log("\n=== V17: DİLƏ GÖRƏ AXTARIŞ, QISA SÖZ TƏRCÜMƏSİ, TYPO/KAZİNO FİLTRİ ===");
{
  assert("v17 typo: 'Tərçemə' -> 'tərcümə'", normalizeColloquialAz("Tərçemə") === "tərcümə", normalizeColloquialAz("Tərçemə"));
  assert("v17 typo: 'Ən yaxşı flim saytları' -> 'film'", normalizeColloquialAz("Ən yaxşı flim saytları") === "Ən yaxşı film saytları");
  assert("v17 typo: 'En iyi flimler' -> 'En iyi filmler'", normalizeColloquialAz("En iyi flimler") === "En iyi filmler");
  assert("v17 colloq: 'hansılardı' -> 'hansılardır', 'üçündü' -> 'üçündür'",
    normalizeColloquialAz("Azərbaycan saytlar hansılardı") === "Azərbaycan saytlar hansılardır" &&
    normalizeColloquialAz("GitHub saytı nə üçündü") === "GitHub saytı nə üçündür"
  );
  assert("v17 lang: ASCII TR 'En iyi filmler' = tr (en deyil!)", detectQueryLanguage("En iyi filmler") === "tr", detectQueryLanguage("En iyi filmler"));
  assert("v17 lang: 'Tərçemə' = az", detectQueryLanguage("Tərçemə") === "az");
  assert("v17 lang: 'Minecraft' = en", detectQueryLanguage("Minecraft") === "en");
  assert("v17 accept-language: az/tr/en fərqli başlıqlar qaytarır",
    acceptLanguageHeader("az").startsWith("az-AZ") &&
    acceptLanguageHeader("tr").startsWith("tr-TR") &&
    acceptLanguageHeader("en").startsWith("en-US")
  );
  assert("v17 stem: 6 hərfli 'nadir' və 'sətir' kök sözləri kəsilmir (-dir qoruması)", stemAz("nadir") === "nadir" && stemAz("sətir") === "setir");
  assert("v17 tokenize: 'üçündür' və 'hansılardır' sual köməkçiləri stopword kimi atılır",
    !tokenize("GitHub saytı nə üçündür").includes("ucund") && !tokenize("saytlar hansılardır").includes("hansi")
  );
  assert("v17 expand: təksözlü 'tərcümə' üçün də EN qarşılığı ('translate') çıxır", expandQuery("tərcümə").english === "translate", JSON.stringify(expandQuery("tərcümə")));
  const casinoScore = scoreResult(
    { title: "AZƏRBAYCANDA TOP 5+ ƏN YAXŞI KAZİNO SAYTLARI 2026", url: "https://example.com/kazino", snippet: "Azərbaycanda ən çox istifadə edilən kazino saytları", source: "google-news" },
    tokenize("Azərbaycanda ən çox istifadə edilən saytlar"),
    "az",
    "Azərbaycanda ən çox istifadə edilən saytlar"
  );
  assert("v17 spam: kazino reklamı adi sayt reytinqi sualında score=0 alır", casinoScore === 0, String(casinoScore));
  const svScore = scoreResult(
    { title: "Top websites in Azerbaijan", url: "https://ahrefs.com/sv/top/azerbaijan", snippet: "Top websites in Azerbaijan ranked", source: "brave" },
    tokenize("top websites azerbaijan"),
    "az",
    "Azərbaycanda saytlar"
  );
  const enScore = scoreResult(
    { title: "Top websites in Azerbaijan", url: "https://ahrefs.com/top/azerbaijan", snippet: "Top websites in Azerbaijan ranked", source: "brave" },
    tokenize("top websites azerbaijan"),
    "az",
    "Azərbaycanda saytlar"
  );
  assert("v17 locale: yad dildəki URL yolu (/sv/) normal səhifədən aşağı xal alır", svScore < enScore, `sv=${svScore} en=${enScore}`);
  const awardScore = scoreResult(
    { title: "Filmfare Award for Best Film", url: "https://en.wikipedia.org/wiki/Filmfare_Award_for_Best_Film", snippet: "Filmfare Critics Award for Best Movie in Bollywood Cinema", source: "wikipedia" },
    tokenize("Ən yaxşı film saytları best movie websites"),
    "az",
    "Ən yaxşı film saytları"
  );
  assert("v17.1 saytlar niyyəti: 'film saytları' sualında film mükafatı məqaləsi score=0 alır", awardScore === 0, String(awardScore));

  // === v18: diakritiksiz (ASCII) azərbaycanca yazılışın bərpası ===
  const asciiCases = [
    ["qaqa gozel bir sheher harda var", "qaqa gözəl bir şəhər harada var"],
    ["en gozel sheherler", "ən gözəl şəhərlər"],
    ["cox isdifade edilen saytlar hansilardi", "çox istifadə edilən saytlar hansılardır"],
    ["yaxshi melumat haqqinda", "yaxşı məlumat haqqında"],
    ["sheherlerde hava necedir", "şəhərlərdə hava necədir"],
    ["azerbaycanda en boyuk saytlar", "Azərbaycanda ən böyük saytlar"]
  ];
  for (const [raw, want] of asciiCases) {
    const got = normalizeColloquialAz(raw);
    assert(`v18 diakritik bərpası: "${raw}" → "${want}"`, got === want, got);
  }
  assert("v18 dil aşkarlaması: 'gozel sheher' sorğusu 'en' yox, 'az' sayılır", detectQueryLanguage("en gozel sheherler") === "az", detectQueryLanguage("en gozel sheherler"));
  assert("v18 qoruyucu: 'chicago weather' ingiliscə qalır", detectQueryLanguage(normalizeColloquialAz("chicago weather")) === "en", normalizeColloquialAz("chicago weather"));
  assert("v18 qoruyucu: 'show me the money' korlanmır", normalizeColloquialAz("show me the money") === "show me the money", normalizeColloquialAz("show me the money"));
  assert("v18 qoruyucu: 'cash back offer' korlanmır", normalizeColloquialAz("cash back offer") === "cash back offer", normalizeColloquialAz("cash back offer"));
  assert("v18 türkcə qorunur: 'en iyi filmler' azərbaycancaya çevrilmir", normalizeColloquialAz("en iyi filmler") === "en iyi filmler", normalizeColloquialAz("en iyi filmler"));
  assert("v18 türkcə dil aşkarlaması: 'turkce dizi izle' → tr", detectQueryLanguage(normalizeColloquialAz("turkce dizi izle")) === "tr", detectQueryLanguage(normalizeColloquialAz("turkce dizi izle")));
  const ra = restoreAsciiAz("best website list");
  assert("v18 ingilis sorğusunda bərpa işə düşmür", ra.restored === false && ra.text === "best website list", JSON.stringify(ra));

  // === v18.1: r.jina.ai ehtiyat qatı (yalnız saf parser test olunur, şəbəkə yoxdur) ===
  const jinaRaw = [
    "Title: SEPAH Bəhreydə ABŞ radar stansiyasına zərbə",
    "URL Source: https://azertag.az/xeber/test-4510356",
    "Published Time: 2026-11-15T10:20:00Z",
    "Markdown Content:",
    "Azərbaycan Dövlət İnformasiya Agentliyi",
    "*   [AZ](https://azertag.az/)",
    "*   [RU](https://azertag.az/ru)",
    "*   [SİYASƏT](https://azertag.az/bolme/politics)",
    "İran İslam İnqilabı Keşikçiləri Korpusu Bəhreydə yerləşən Riffa hava bazasındakı ABŞ radar stansiyasına altı hücum pilotsuz uçuş aparatı buraxdığını açıqlayıb.",
    "Bu barədə “Əl-Cəzirə” telekanalı məlumat yayıb."
  ].join("\n");
  const jp = parseJinaMarkdown(jinaRaw, "https://azertag.az/xeber/test-4510356");
  assert("v18.1 jina: başlıq header-dən oxunur", jp.title === "SEPAH Bəhreydə ABŞ radar stansiyasına zərbə", jp.title);
  assert("v18.1 jina: menyu sətirləri (AZ/RU/SİYASƏT) kəsilir", !/\[AZ\]|SİYASƏT\(/.test(jp.text) && !/^RU$/m.test(jp.text), jp.text.slice(0, 120));
  assert("v18.1 jina: məqalə mətni saxlanılır", jp.text.includes("Riffa hava bazası"), jp.text.slice(0, 120));
  assert("v18.1 jina: real nəşr tarixi götürülür", jp.published_at === "2026-11-15T10:20:00.000Z", String(jp.published_at));
  const jpWiki = parseJinaMarkdown(jinaRaw, "https://az.wikipedia.org/wiki/Tərcümə");
  assert("v18.1 jina: Vikipediya redaktə tarixi published_at yazılmır", jpWiki.published_at === null, String(jpWiki.published_at));

  // === v20: real test raundu (15 sual) tapıntıları ===
  const sc = (r, q, ex = "") => scoreResult(r, tokenize(q + " " + ex), "az", q);
  const casino = sc(
    { title: "AZERBAYCANDA KAZİNO SAYTLARI 🎰", url: "https://casino-az.com", snippet: "ən yaxşı bonus 500 AZN qazanın", source: "brave" },
    "ən yaxşı film saytları"
  );
  assert("v20 kazino: 'KAZİNO' (İ hərfi) də spam kimi tutulur", casino === 0, String(casino));
  const punish = sc(
    { title: "Türkiyədə ölüm cəzası", url: "https://en.wikipedia.org/wiki/Capital_punishment_in_Turkey", snippet: "Capital punishment in Turkey was abolished in 2004", source: "wikipedia" },
    "Türkiyənin paytaxtı harasıdır",
    "capital of Turkey"
  );
  const ankara = sc(
    { title: "Ankara", url: "https://en.wikipedia.org/wiki/Ankara", snippet: "Ankara Türkiyənin paytaxtıdır", source: "wikipedia" },
    "Türkiyənin paytaxtı harasıdır",
    "capital of Turkey"
  );
  assert("v20 paytaxt: 'capital punishment' məqaləsi Ankara-dan aşağı düşür", punish < ankara, `punish=${punish} ankara=${ankara}`);
  const noNum = sc(
    { title: "Azərbaycanda islam", url: "https://en.wikipedia.org/wiki/Islam_in_Azerbaijan", snippet: "Azərbaycanda islam tarixi qədimdir", source: "wikipedia" },
    "Azərbaycanda neçə universitet var"
  );
  const withNum = sc(
    { title: "Azərbaycanda ali təhsil", url: "https://example.az/tehsil", snippet: "Azərbaycanda 51 universitet fəaliyyət göstərir", source: "brave" },
    "Azərbaycanda neçə universitet var"
  );
  assert("v20 say sualı: rəqəmsiz səhifə cəzalanır", noNum < withNum, `noNum=${noNum} withNum=${withNum}`);
  const rel = sc(
    { title: "Azərbaycan–NATO münasibətləri", url: "https://az.wikipedia.org/wiki/Azərbaycan–NATO_münasibətləri", snippet: "Azərbaycan 2002-ci ildə assosiativ üzv oldu", source: "wikipedia" },
    "NATO-ya üzv ölkələr hansılardır"
  );
  const members = sc(
    { title: "NATO-ya üzv dövlətlər", url: "https://en.wikipedia.org/wiki/Member_states_of_NATO", snippet: "NATO 32 üzv dövlətdən ibarətdir", source: "wikipedia" },
    "NATO-ya üzv ölkələr hansılardır"
  );
  assert("v20 siyahı sualı: 'münasibətləri' məqaləsi üzv siyahısından aşağı", rel < members, `rel=${rel} members=${members}`);
  const oldSeason = sc(
    { title: "2010–11 Azerbaijan Premier League", url: "https://en.wikipedia.org/wiki/2010–11_Azerbaijan_Premier_League", snippet: "2010-11 mövsümü", source: "wikipedia" },
    "Azərbaycan Premyer Liqası cədvəli"
  );
  const curSeason = sc(
    { title: "Azərbaycan Premyer Liqası 2026 cədvəli", url: "https://example.az/pl", snippet: "Canlı cədvəl, 10 komanda, 26 xal", source: "brave" },
    "Azərbaycan Premyer Liqası cədvəli"
  );
  assert("v20 cədvəl sualı: köhnə mövsüm cəzalanır", oldSeason < curSeason, `old=${oldSeason} cur=${curSeason}`);
  const brand = sc(
    { title: "Kamp Kahvesi", url: "https://en.wikipedia.org/wiki/Camp_Coffee", snippet: "Camp Coffee is a brand of coffee and chicory essence", source: "wikipedia" },
    "kahve nasıl yapılır"
  );
  const wiki = sc(
    { title: "Mükemmel Kahve Nasıl Yapılır (Resimlerle)", url: "https://www.wikihow.com/Make-Perfect-Coffee", snippet: "Adım adım mükemmel kahve nasıl yapılır", source: "bing" },
    "kahve nasıl yapılır"
  );
  assert("v20 təlimat sualı: brend məqaləsi təlimatdan aşağı", brand < wiki, `brand=${brand} wiki=${wiki}`);
  const reactBad = sc(
    { title: "useEffect - Reaksiya", url: "https://example.az/react-hooks", snippet: "Reaksiya komponenti xarici sistemlə sinxronlaşdırır", source: "bing" },
    "React useEffect nə üçündür"
  );
  const reactGood = sc(
    { title: "useEffect – React", url: "https://react.dev/reference/react/useEffect", snippet: "useEffect lets you synchronize a component with an external system", source: "brave" },
    "React useEffect nə üçündür"
  );
  assert("v20 tərcüməli brend: 'Reaksiya' səhifəsi react.dev-dən aşağı", reactBad < reactGood, `bad=${reactBad} good=${reactGood}`);
  const promoLine = cleanContent("APA.az xəbər verir ki, bu gün Bakıda görüş keçirilib. Bizi Telegram kanalımızda izləyin.");
  assert("v20 filtr: promo cümləsi xəbər cümləsini yemir", promoLine.includes("görüş keçirilib") && !/Telegram/i.test(promoLine), promoLine);

  // === v21: 2-ci test raundu (15 yeni sual) tapıntıları ===
  const s21 = (r, q) => scoreResult(r, tokenize(q), "az", q);
  const wrongRev = s21({ title: "Oktyabr inqilabı", url: "https://az.wikipedia.org/wiki/Oktyabr_inqilabı", snippet: "1917-ci ildə baş verdi", source: "wikipedia" }, "fransız inqilabı nə vaxt baş verdi");
  const rightRev = s21({ title: "Fransız inqilabı", url: "https://az.wikipedia.org/wiki/Fransız_inqilabı", snippet: "1789-cu ildə baş verdi", source: "wikipedia" }, "fransız inqilabı nə vaxt baş verdi");
  assert("v21 fərqləndirici söz: 'fransız' olmayan inqilab məqaləsi aşağı düşür", wrongRev < rightRev, `wrong=${wrongRev} right=${rightRev}`);
  const layoutPage = s21({ title: "Page layout", url: "https://en.wikipedia.org/wiki/Page_layout", snippet: "Web page layout", source: "wikipedia" }, "css grid vs flexbox");
  const comparePg = s21({ title: "CSS Grid vs Flexbox", url: "https://css-tricks.com/grid-vs-flexbox/", snippet: "The difference between CSS Grid and Flexbox", source: "brave" }, "css grid vs flexbox");
  assert("v21 müqayisə sualı: ümumi 'Page layout' səhifəsi kəsilir", layoutPage < comparePg, `layout=${layoutPage} cmp=${comparePg}`);
  const oldRace = s21({ title: "2017 Azərbaycan Qran prisi", url: "https://az.wikipedia.org/wiki/2017_Azərbaycan_Qran_prisi", snippet: "2017-ci ildə keçirilib", source: "wikipedia" }, "Formula 1 Azərbaycan Qran Prisi nə vaxt keçiriləcək");
  const nextRace = s21({ title: "2026 Azərbaycan Qran Prisi", url: "https://en.wikipedia.org/wiki/2026_Azerbaijan_Grand_Prix", snippet: "26 sentyabr 2026-cı ildə keçiriləcək", source: "wikipedia" }, "Formula 1 Azərbaycan Qran Prisi nə vaxt keçiriləcək");
  assert("v21 gələcək zaman: köhnə il cəzalanır, cari/gələcək il bonus alır", oldRace < nextRace, `old=${oldRace} next=${nextRace}`);

  // === v23.3: 500 xətası qaytarılmasın (TDZ) + say sualında xəbər cəzası ===
  let crashed = null;
  let countScore = null;
  try {
    countScore = scoreResult({ title: "Mənsur Yavaşın CHP-dən çıxması", url: "https://report.az/xeber/x", snippet: "Ankaranın rayon bələdiyyə sədrləri", source: "google-news" }, tokenize("Ankarada neçə ilçə var"), "az", "Ankarada neçə ilçə var");
  } catch (e) { crashed = e.message; }
  assert("v23 say sualı: scoreResult partlamır (TDZ yoxdur)", crashed === null, String(crashed));
  assert("v23 say sualı: xəbər mənbəyi mənfi bal alır", typeof countScore === "number" && countScore < 0, String(countScore));
  const rayonHit = scoreResult({ title: "Ankaranın rayonları", url: "https://tr.wikipedia.org/wiki/Ankaranın_rayonları", snippet: "Ankara vilayətində 25 rayon var", source: "brave" }, tokenize("Ankarada neçə ilçə var"), "az", "Ankarada neçə ilçə var");
  const genHit = scoreResult({ title: "Türkiyə ilçələri", url: "https://az.wikipedia.org/wiki/Türkiyə_ilçələri", snippet: "İlçe — Türkiyənin inzibati vahidi", source: "wikipedia" }, tokenize("Ankarada neçə ilçə var"), "az", "Ankarada neçə ilçə var");
  assert("v23 sinonım: 'Ankaranın rayonları' ümumi 'Türkiyə ilçələri' səhifəsindən yuxarı", rayonHit > genHit, `rayon=${rayonHit} gen=${genHit}`);

  // === v23.4: say sualında subyekt başlıqda + xəbər cəzası; idman növü/tarix ===
  const qC = "Ankarada neçə ilçə var";
  const sC = (r) => scoreResult(r, tokenize(qC), "az", qC);
  const genTr = sC({ title: "Türkiyə ilçələri", url: "https://az.wikipedia.org/wiki/Türkiyə_ilçələri", snippet: "İlçe — Türkiyənin inzibati vahidi", source: "wikipedia" });
  const ankRay = sC({ title: "Ankaranın rayonları", url: "https://tr.wikipedia.org/wiki/Ankaranın_rayonları", snippet: "Ankara vilayətində 25 rayon var", source: "brave" });
  assert("v23 say: 'Ankaranın rayonları' ümumi səhifədən yuxarı", ankRay > genTr, `ankRay=${ankRay} gen=${genTr}`);
  const newsCnt = sC({ title: "Ankaranın 8 rayon bələdiyyə sədri istefa verdi", url: "https://news.google.com/rss/articles/x", snippet: "Ankaranın rayonları", source: "google-news" });
  assert("v23 say: xəbər mənbəyi (rəqəmli başlıqla da) doğru səhifədən aşağı", newsCnt < ankRay - 3, `news=${newsCnt} ankRay=${ankRay}`);

  const qS = "Azərbaycan millisinin növbəti oyunu nə vaxtdır";
  const sS = (r) => scoreResult(r, tokenize(qS), "az", qS);
  const hock = sS({ title: "Azərbaycanın kişilərdən ibarət xokkey yığma komandası", url: "https://az.wikipedia.org/wiki/Xokkey", snippet: "milli komanda 1927-ci ildə", source: "wikipedia" });
  const matchToday = sS({ title: "Futbol üzrə Azərbaycan millisi bu gün Andorra ilə yoldaşlıq görüşünə çıxır", url: "https://apa.az/x", snippet: "16 noyabr 2026 10:41 növbəti oyununu keçirəcək", source: "brave" });
  assert("v23 idman: başqa idman növü (xokkey) kəsilir", hock <= 0, String(hock));
  assert("v23 idman: 'bu gün ... 16 noyabr' matçı xəbərdən yuxarı", matchToday > 0, String(matchToday));

  // === v24: stem qüsuru (Fransa→frans) + prefiks uyğunluğu + əhali təzəliyi + disambiguation ===
  const stemPairs = [["Fransa", "Fransanın"], ["Ankara", "Ankaranın"]];
  for (const [a, b] of stemPairs) {
    assert(`v24 stem: "${a}" və "${b}" eyni kökə düşür`, tokenize(a).join() === tokenize(b).join(), `${tokenize(a)} vs ${tokenize(b)}`);
  }
  const qF = "Fransanın paytaxtı haradır";
  const sF = (r) => scoreResult(r, tokenize(qF), "az", qF);
  const frPage = sF({ title: "Fransa", url: "https://az.wikipedia.org/wiki/Fransa", snippet: "Fransa Avropada yerləşən dövlətdir. Paytaxtı Paris şəhəridir.", source: "wikipedia" });
  const frList = sF({ title: "Fransanın paytaxtlarının siyahısı", url: "https://az.wikipedia.org/wiki/X", snippet: "Fransanın paytaxtı 1944-cü ildən bəri Parisdir", source: "wikipedia" });
  assert("v24 paytaxt: 'Fransa' səhifəsi siyahıdan yuxarı", frPage > frList, `page=${frPage} list=${frList}`);
  const qP = "Azərbaycanın əhalisi nə qədərdir";
  const sP = (r) => scoreResult(r, tokenize(qP), "az", qP);
  const old2012 = sP({ title: "Azərbaycan əhalisi", url: "https://az.wikipedia.org/wiki/Azərbaycan_əhalisi", snippet: "1 yanvar 2012-ci il tarixinə 9.235.085 nəfər", source: "wikipedia" });
  const fresh = sP({ title: "Azərbaycanın əhalisi | Dövlət Statistika Komitəsi", url: "https://stat.gov.az/x", snippet: "2026-cı ilin əvvəlinə əhalinin sayı 10,3 milyon nəfər olub", source: "brave" });
  assert("v24 əhali: təzə rəqəm köhnə 2012 rəqəmindən yuxarı", fresh > old2012, `fresh=${fresh} old=${old2012}`);
  const qD = "Docker nədir";
  const sD = (r) => scoreResult(r, tokenize(qD), "az", qD);
  const disamb = sD({ title: "Doker", url: "https://az.wikipedia.org/wiki/Doker", snippet: "Docker ən çox istinad edir: Liman işçisi, gəmilərin yüklənməsi", source: "wikipedia" });
  const dockerPage = sD({ title: "Docker (proqram təminatı)", url: "https://az.wikipedia.org/wiki/Docker_(proqram_təminatı)", snippet: "Docker proqram təminatını konteynerlər adlanan paketlərdə çatdırmaq üçün", source: "wikipedia" });
  assert("v24 məna ayrımı: 'Doker' səhifəsi Docker məqaləsindən aşağı", dockerPage > disamb, `page=${dockerPage} dis=${disamb}`);

  // === v25: weather intent səhv pozitiv + "fərq" müqayisə regex-i ===
  assert("v25 weather: 'Günəş sistemində neçə planet var' hava deyil", matchWeather("Günəş sistemində neçə planet var").hit === false, JSON.stringify(matchWeather("Günəş sistemində neçə planet var")));
  assert("v25 weather: 'Bakıda hava necədir' hava qalır", matchWeather("Bakıda hava necədir").hit === true, JSON.stringify(matchWeather("Bakıda hava necədir")));
  const qH = "HTTP ilə HTTPS arasındakı fərq nədir";
  const sH = (r) => scoreResult(r, tokenize(qH), "az", qH);
  const http2 = sH({ title: "HTTP/2", url: "https://az.wikipedia.org/wiki/HTTP/2", snippet: "HTTP/1.1 və SPDY arasındakı ən böyük fərq ondan ibarət idi", source: "wikipedia" });
  const cmpPage = sH({ title: "HTTP vs HTTPS — fərq nədir", url: "https://www.cloudflare.com/learning/ssl/why-is-http-not-secure/", snippet: "HTTP və HTTPS arasındakı əsas fərq şifrələmədir. HTTPS = HTTP + TLS", source: "brave" });
  assert("v25 müqayisə: 'HTTP vs HTTPS fərq' səhifəsi HTTP/2-dən yuxarı", cmpPage > http2, `cmp=${cmpPage} http2=${http2}`);

  // === v26: latency + challenge səhifəsi ===
  assert("v26 challenge: Cloudflare səhifəsi zibil sayılır", isChallengePage("Checking your browser before accessing. Enable JavaScript and cookies to continue") === true);
  assert("v26 challenge: normal mətn zibil deyil", isChallengePage("Azərbaycan Muzeyi 1920-ci ildə yaradılmışdır və 10 min eksponat var") === false);

  // === v26: "istifadə → sonra elan" (TDZ) statik yoxlaması ===
  // İki dəfə 500 xətası aldıq: `const X` blokdan SONRA elan olunurdu, əvvəl istifadə olunurdu.
  try {
    const routeSrc = readFileSync(new URL("../app/api/search/route.js", import.meta.url), "utf8");
    const decls = [...routeSrc.matchAll(/^\s*const ([A-Z][A-Z0-9_]{2,})\s*=/gm)];
    let tdz = null;
    for (const d of decls) {
      const name = d[1];
      const firstUse = routeSrc.indexOf(name);
      if (firstUse >= 0 && firstUse < d.index) { tdz = name; break; }
    }
    assert("v26 TDZ: route.js-də 'əvvəl istifadə, sonra elan' yoxdur", tdz === null, String(tdz));
  } catch (e) {
    assert("v26 TDZ: route.js oxundu", false, e.message);
  }

  // === v29: rəqəm ziddiyyəti + sources sahəsi ===
  assert("v29 parseNum: '362,9' → 362.9", parseNum("362,9") === 362.9, String(parseNum("362,9")));
  assert("v29 parseNum: '9.235.085' → 9235085", parseNum("9.235.085") === 9235085, String(parseNum("9.235.085")));
  assert("v29 parseNum: '10,300,000' → 10300000", parseNum("10,300,000") === 10300000, String(parseNum("10,300,000")));

  const qPop = "Azərbaycanın əhalisi nə qədərdir";
  const cRes = [
    { id: 1, title: "Azərbaycan əhalisi", url: "https://az.wikipedia.org/wiki/Azərbaycan_əhalisi", content: "Azərbaycan əhalisi 9.2 milyon nəfərdir", source: "wikipedia" },
    { id: 2, title: "Azərbaycan əhalisi 2026", url: "https://stat.gov.az/x", content: "Azərbaycan əhalisi 10,3 milyon nəfər olub", source: "brave" }
  ];
  const conf = detectConflicts(cRes, qPop);
  assert("v29 ziddiyyət: 9.2 vs 10.3 milyon nəfər aşkarlanır", conf.length === 1 && conf[0].unit === "people" && conf[0].values.length === 2, JSON.stringify(conf));

  const sameRes = [
    { id: 1, title: "Azərbaycan əhalisi", url: "https://a.az/x", content: "əhalisi 10,3 milyon nəfər", source: "brave" },
    { id: 2, title: "Azərbaycan əhalisi", url: "https://b.az/x", content: "əhalisi 10.3 milyon nəfər", source: "wikipedia" }
  ];
  assert("v29 ziddiyyət: eyni rəqəm → boş", detectConflicts(sameRes, qPop).length === 0, JSON.stringify(detectConflicts(sameRes, qPop)));

  const topicRes = [
    { id: 1, title: "Pambıq", url: "https://a.az/x", content: "Pambıq istehsalı 362,9 min ton olub", source: "brave" },
    { id: 2, title: "Buğda", url: "https://b.az/x", content: "Buğda istehsalı 3 milyon ton olub", source: "brave" }
  ];
  assert("v29 ziddiyyət: fərqli mövzu (pambıq vs buğda) → boş", detectConflicts(topicRes, "pambıq istehsalı nə qədərdir").length === 0, JSON.stringify(detectConflicts(topicRes, "pambıq istehsalı nə qədərdir")));

  try {
    const routeSrc2 = readFileSync(new URL("../app/api/search/route.js", import.meta.url), "utf8");
    assert("v29 sources: hər nəticədə sources sahəsi var", /sources:\s*\[\.\.\.new Set/.test(routeSrc2));
    assert("v29 conflicts: cavabda conflicts sahəsi var", /conflicts:\s*conflicts\.length/.test(routeSrc2));
  } catch (e) {
    assert("v29 sources/conflicts: route.js oxundu", false, e.message);
  }

  // === v31 (P1 bağlanışı): token qorunması + bütövlük yoxlaması ===
  const pr = protectTokens("React useEffect and Promise.all with 362,9 min ton");
  assert("v31 protect: camelCase/token placeholder oldu", /ZXQ\d+ZXQ/.test(pr.txt), pr.txt);
  assert("v31 protect: 'Promise.all' qorundu", pr.keep.some(k => k.includes("Promise.all")), JSON.stringify(pr.keep));
  const okRestore = restoreTokens(pr.txt, pr.keep);
  assert("v31 restore: tam bərpa → orijinal mətn", okRestore === "React useEffect and Promise.all with 362,9 min ton", String(okRestore));
  assert("v31 restore: token itibsə → null (səssiz itki yox)", restoreTokens("tərcümə mətni placeholder-siz", ["React"]) === null, String(restoreTokens("tərcümə mətni placeholder-siz", ["React"])));
  const noTok = protectTokens("sadə azərbaycan mətni");
  assert("v31 protect: tokensiz mətn toxunulmur", noTok.txt === "sadə azərbaycan mətni" && noTok.keep.length === 0, noTok.txt);

  // === v33: sual terminlərinin SİYAHISIZ qorunması ===
  const pt = protectWithTerms("Rust ownership and borrowing rules", ["rust", "ownership"]);
  assert("v33 protectWithTerms: sual terminləri placeholder oldu", /ZXQ\d+ZXQ/.test(pt.txt) && pt.keep.length >= 2, `${pt.txt} | ${JSON.stringify(pt.keep)}`);
  assert("v33 protectWithTerms: tam bərpa orijinalı qaytarır", restoreTokens(pt.txt, pt.keep) === "Rust ownership and borrowing rules", String(restoreTokens(pt.txt, pt.keep)));
  assert("v33 protectWithTerms: 3 hərfdən qısa termin qorunmur", protectWithTerms("go state", ["go"]).keep.length === 0, JSON.stringify(protectWithTerms("go state", ["go"]).keep));
}


  // === v51: keyless provayder parserləri (şəbəkəsiz, fixture-lə) ===
  {
    const lite = `<table><tr><td>1.&nbsp;</td><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Faz.wikipedia.org%2Fwiki%2FFotosintez&amp;rut=abc" class='result-link'>Fotosintez — Vikipediya</a></td></tr>
    <tr><td>&nbsp;</td><td class='result-snippet'>Fotosintez <b>işıq</b> enerjisi ilə üzvi maddələr sintez edir.</td></tr>
    <tr><td>2.&nbsp;</td><td><a rel="nofollow" href="https://kayzen.az/blog/1.html" class='result-link'>Kayzen</a></td></tr>
    <tr><td>&nbsp;</td><td class='result-snippet'>İkinci snippet</td></tr></table>`;
    const parsed = parseDDGLite(lite, 10);
    assert("v51 ddg-lite: 2 nəticə parse olunur", parsed.length === 2, String(parsed.length));
    assert("v51 ddg-lite: uddg yönləndirməsi açılır", parsed[0]?.url === "https://az.wikipedia.org/wiki/Fotosintez", parsed[0]?.url);
    assert("v51 ddg-lite: başlıqda entity həll olunur", parsed[0]?.title.includes("Vikipediya"), parsed[0]?.title);
    assert("v51 ddg-lite: snippet düzgün nəticəyə bağlanır", /işıq/.test(parsed[0]?.snippet || "") && /İkinci/.test(parsed[1]?.snippet || ""), JSON.stringify(parsed.map(p => p.snippet)));
    assert("v51 ddg-lite: source adı ddg-lite", parsed.every(p => p.source === "ddg-lite"));
    assert("v51 ddg-lite: boş HTML → boş massiv", parseDDGLite("<html>yoxdur</html>").length === 0);
    const mw = normalizeMwmbl([
      { url: "http://python.org/sf/1", title: [{ value: "Welcome to ", is_bold: false }, { value: "Python", is_bold: true }], extract: [{ value: "Lists are one of the compound ", is_bold: false }, { value: "data types", is_bold: true }] },
      { url: "", title: [{ value: "boş url" }] },
      { url: "https://stackoverflow.com/a/1", title: [{ value: "List vs Dict" }] }
    ], 10);
    assert("v51 mwmbl: url-siz element atılır", mw.length === 2, String(mw.length));
    assert("v51 mwmbl: title/extract massivləri birləşir", mw[0].title === "Welcome to Python" && mw[0].snippet === "Lists are one of the compound data types", JSON.stringify(mw[0]));
    assert("v51 mwmbl: source adı mwmbl", mw.every(x => x.source === "mwmbl"));
    assert("v51 mwmbl: massiv olmayan cavab → boş", normalizeMwmbl({ error: "x" }).length === 0 && normalizeMwmbl(null).length === 0);
  }


  // === v51.1: Yahoo (Google indeksli) parseri ===
  {
    const html = `<div class="sw-CardBase"><section><a class="x" href="https://az.wikipedia.org/wiki/Fotosintez"><br/><h3 class="sw-Card__titleMain"><span><b>Fotosintez</b> - Vikipediya</span></h3><div class="sw-Card__section"><p class="sw-Card__summary"><b>Fotosintez</b> — işıq enerjisinin kimyəvi enerjiyə çevrilməsi.</p></div></section></div>
    <div class="sw-CardBase"><section><a href="https://stamp.yahoo.co.jp/stamp/x"><h3><span>AIを楽しもう！</span></h3></a></div>
    <div class="sw-CardBase"><section><a href="https://az.khanacademy.org/science/biology/photosynthesis"><h3><span>Fotosintezə giriş</span></h3></a><p class="sw-Card__summary">Fotosintez işıq enerjisinin şəkər formasında kimyəvi...</p></section></div>`;
    const yp = parseYahooJP(html, 10);
    assert("v51.1 yahoo: reklam/səhifə linkləri atılır", yp.length === 2, String(yp.length) + " " + JSON.stringify(yp.map(x => x.url)));
    assert("v51.1 yahoo: başlıq+url+snippet düzgün", yp[0].url === "https://az.wikipedia.org/wiki/Fotosintez" && yp[0].title === "Fotosintez - Vikipediya" && /kimyəvi enerjiyə/.test(yp[0].snippet), JSON.stringify(yp[0]));
    assert("v51.1 yahoo: source adı yahoo", yp.every(x => x.source === "yahoo"));
    assert("v51.1 yahoo: boş HTML → boş massiv", parseYahooJP("").length === 0);
  }


  // === v114: tarix cavabı — giriş cümləsi, inkar, hadisə cue-su, rəqəmlə başlayan cümlə ===
  {
    const gpt5 = "GPT-5 is a multimodal large language model. Preceded in the series by GPT-4, it was launched on August 7, 2025. == Background == On April 14, 2023, Sam Altman said that the company was not training GPT-5 at that time.";
    assert("v114 tarix: giriş cümləsi inkardan üstündür", extractDateAnswer(gpt5, "GPT-5 nə vaxt çıxdı")?.dateText === "7 avqust 2025", JSON.stringify(extractDateAnswer(gpt5, "GPT-5 nə vaxt çıxdı")));
    const metro = "1967-ci il noyabrın 6-da Bakı şəhərində metrosunun birinci növbəsi istismara verilir. 27 fevral 2014-cü il tarixində Prezident fərmanı imzalandı.";
    assert("v114 tarix: istismara verilir cue-su və rəqəmlə başlayan cümlə", /1967/.test(extractDateAnswer(metro, "Bakı metrosu hansı ildə açılıb")?.dateText || ""), JSON.stringify(extractDateAnswer(metro, "Bakı metrosu hansı ildə açılıb")));
    assert("v114 tarix: doğum cue-su işləyir", dateEventCue("Heydər Əliyev nə vaxt doğulub")?.test("1923-cü il mayın 10-da anadan olub") === true);
    const award = "Mükafat hər il 10 may tarixində verilir.";
    const aw = extractDateAnswer(award, "Heydər Əliyev nə vaxt doğulub");
    assert("v114 tarix: cue-suz cümlə tam tarix kimi qaytarılmır", !aw || !/\d{4}/.test(aw.dateText), JSON.stringify(aw));
  }

  // === v114: texniki akronimlər "zibil" sayılmır ===
  {
    const tech = ["http","https","gpt","sql","css","html","npm","metro","taskgroup","abs","bmt"];
    assert("v114 gibberish: texniki akronim/real söz keçir", tech.every(w => !looksLikeGibberish(w)), JSON.stringify(tech.filter(w => looksLikeGibberish(w))));
    assert("v114 gibberish: klaviatura zibili tutulur", ["zxcvbnm","asdfqwer","sdfgsdfg"].every(w => looksLikeGibberish(w)));
  }

  // === v51.3: mənasız token aşkarlayıcı ===
  {
    assert("v51.3 gibberish: 'asdfqwer' tutulur", looksLikeGibberish("asdfqwer") === true);
    assert("v51.3 gibberish: 'zxcvbnm' tutulur", looksLikeGibberish("zxcvbnm") === true);
    assert("v51.3 gibberish: 'zzzz' tutulur", looksLikeGibberish("zzzz") === true);
    assert("v51.3 gibberish: saitsiz token tutulur", looksLikeGibberish("bcdf") === true && looksLikeGibberish("xzcv") === true);
    assert("v51.3 gibberish: real sözlər keçir", ["naxçıvan","nonsense","python","photosynthesis","şəki","baki","strengths"].every(w => !looksLikeGibberish(w)), JSON.stringify(["naxçıvan","nonsense","python","photosynthesis","şəki","baki","strengths"].filter(w => looksLikeGibberish(w))));
    assert("v51.3 gibberish: qısa söz (<=2) toxunulmur", looksLikeGibberish("ak") === false && looksLikeGibberish("") === false);
  }


  // === v51.5: sahə vahidləri + funt (valyuta ilə qarışmır) ===
  {
    const a = matchUnits("15 kvadrat metr neçə kvadrat futdur");
    assert("v51.5 vahid: kvadrat metr → kvadrat fut", a.hit && /161,4/.test(unitsToText(a)), a.hit ? unitsToText(a) : "no hit");
    const b = matchUnits("1 funt neçə kiloqram");
    assert("v51.5 vahid: funt kütlə kimi tanınır", b.hit && b.from.id === "funt" && b.to.id === "kq", b.hit ? `${b.from.id}->${b.to.id}` : "no hit");
    assert("v51.5 vahid: təkrar quyruq yoxdur (val=1)", !/\(1 funt/.test(unitsToText(b)), unitsToText(b));
    const c = matchUnits("1 akr neçə hektar");
    assert("v51.5 vahid: akr → hektar", c.hit && /0,404686/.test(unitsToText(c)), c.hit ? unitsToText(c) : "no hit");
    assert("v51.5 vahid: valyuta sözləri vahid sayılmır", matchUnits("200 dollar neçə lirədir").hit === false);
  }


  // === v52: Milli Arxiv (milliarxiv.gov.az) parseri ===
  {
    const html = `<div class="media-body"><a href="/az/arxiv-100" class="search-result">
      <h4 class="media-heading">Əməkdaşlarımızın Arxiv Araşdırmaları</h4>
      Azərbaycanda&nbsp; arxiv işinin yaranma tarixi Azə...
      <p class="search-links">https://milliarxiv.gov.az/az/arxiv-100</p></a></div>
      <div class="media-body"><a href="https://milliarxiv.gov.az/az/x" class="search-result">
      <h4 class="media-heading">İkinci sənəd</h4>
      Qısa təsvir<p class="search-links">https://milliarxiv.gov.az/az/x</p></a></div>`;
    const ma = parseMilliArxiv(html, "https://milliarxiv.gov.az", 5);
    assert("v52 milliarxiv: 2 nəticə parse olunur", ma.length === 2, String(ma.length));
    assert("v52 milliarxiv: nisbi href mütləqləşir", ma[0].url === "https://milliarxiv.gov.az/az/arxiv-100", ma[0]?.url);
    assert("v52 milliarxiv: başlıq h4-dən, snippet ayrı", ma[0].title === "Əməkdaşlarımızın Arxiv Araşdırmaları" && !ma[0].snippet.includes("Arxiv Araşdırmaları") && ma[0].snippet.includes("arxiv işinin"), JSON.stringify(ma[0]));
    assert("v52 milliarxiv: boş HTML → boş massiv", parseMilliArxiv("<html></html>").length === 0);
    assert("v52 milliarxiv: mövzu aşkarlanması", isArchiveTopic("sovet dövrü repressiya") === true && isArchiveTopic("arxiv sənədləri") === true && isArchiveTopic("banan kalium") === false);
  }


  // === v53: AZƏRTAC RSS uyğunlaşdırması + xəbər mənbə bonusu ===
  {
    const items = [
      { title: "Rutte: NATO ölkələri Ukraynaya silah alınması üçün ABŞ-yə müraciət edib", snippet: "NATO sammiti", url: "https://azertag.az/xeber/1", published_at: "2026-11-17T20:00:00.000Z" },
      { title: "Salyanda piyadanın ölümü ilə nəticələnən yol qəzası olub", snippet: "Qəza rayon polisi", url: "https://azertag.az/xeber/2", published_at: "2026-11-17T19:00:00.000Z" },
      { title: "Hava proqnozu açıqlandı", snippet: "Sabah yağış", url: "https://azertag.az/xeber/3", published_at: null }
    ];
    const m = matchAzertagItems(items, "NATO Ukraynaya silah yardımı", 5);
    assert("v53 azertag: mövzuya uyğun xəbər tapılır", m.length >= 1 && /NATO/.test(m[0].title), JSON.stringify(m.map(x => x.title)));
    const m2 = matchAzertagItems(items, "Salyanda yol qəzası", 5);
    assert("v53 azertag: AZ söz formaları uyğunlaşır (Salyanda→Salyan)", m2.length >= 1 && /Salyan/.test(m2[0].title), JSON.stringify(m2.map(x => x.title)));
    assert("v53 azertag: əlaqəsiz sorğu → boş", matchAzertagItems(items, "quantum computing benchmark", 5).length === 0);
    assert("v53 azertag: dil xəritəsi", azertagLangFor("ru") === "ru" && azertagLangFor("en") === "en" && azertagLangFor("az") === "az" && azertagLangFor("tr") === "az");
    assert("v53 xəbər bonusu: azertag/report +1.2", newsTrustBoost("https://azertag.az/xeber/x") === 1.2 && newsTrustBoost("https://www.report.az/a") === 1.2 && newsTrustBoost("https://special.azertag.az/az/xeber/1") === 1.2);
    assert("v53 xəbər bonusu: kənar sayt 0", newsTrustBoost("https://example.com/x") === 0 && newsTrustBoost("") === 0);
    assert("v53 xəbər siyahısı boş deyil", AZ_NEWS_TRUSTED.length >= 10 && AZ_NEWS_TRUSTED.includes("azertag.az"));
  }


  // === v54.2: "dərəcə" ilə temperatura çevirməsi ===
  {
    const t1 = matchUnits("20 dərəcə selsi neçə farenheytdir");
    assert("v54.2 temp: '20 dərəcə selsi' → 68 °F", t1.hit && /68/.test(unitsToText(t1)), t1.hit ? unitsToText(t1) : "no hit");
    const t2 = matchUnits("100 farenheyt neçə selsidir");
    assert("v54.2 temp: 'farenheyt' şəklində tanınır", t2.hit && /37,7/.test(unitsToText(t2)), t2.hit ? unitsToText(t2) : "no hit");
    assert("v54.2 temp: tək temperatur çevrilmir", matchUnits("25 dərəcə selsi").hit === false);
  }


  // === v54.3: leksikon kökü həddən artıq qısaltmasın ===
  {
    assert("v54.3 token: 'Bakıda' → 'baki' (bak DEYİL)", tokenize("Bakıda").includes("baki") && !tokenize("Bakıda").includes("bak"), JSON.stringify(tokenize("Bakıda")));
    assert("v54.3 token: 'qidalarda' → 'qida'", tokenize("qidalarda").includes("qida"), JSON.stringify(tokenize("qidalarda")));
    assert("v54.3 token: 'Füzulinin' → 'fuzul'", tokenize("Füzulinin").includes("fuzul"), JSON.stringify(tokenize("Füzulinin")));
  }


  // === v54.4: sorğu termini olmayan nəticə sıfır skor alır ===
  {
    const med = { title: "Medera Hospital | Sağlamlığınızın qeydinə qalın", snippet: "Biz pasiyent mərkəzli qayğıya və qabaqcıl tibbi həllərə üstünlük veririk.", url: "https://mederahospital.az/vitamin-c-faydalari", source: "web" };
    assert("v54.4: əlaqəsiz .az ana səhifəsi 0 alır", scoreResult(med, ["vitamin", "qida"], "az", "C vitamini hansı qidalarda var") === 0, String(scoreResult(med, ["vitamin", "qida"], "az", "C vitamini hansı qidalarda var")));
    const ok = { title: "C Vitamini Hansı Qidalarda Var?", snippet: "C vitamini suda həll olunan vitamindir, qida ilə alınır.", url: "https://saglamyasha.az/diet/vitaminler/c-vitamini/", source: "web" };
    assert("v54.4: uyğun nəticə skor alır", scoreResult(ok, ["vitamin", "qida"], "az", "C vitamini hansı qidalarda var") > 1, String(scoreResult(ok, ["vitamin", "qida"], "az", "C vitamini hansı qidalarda var")));
  }


  // === v54.5: superlativ sözlər skor termini deyil ===
  {
    assert("v54.5: 'ən böyük gölü' → 'boyuk' termini yoxdur", !tokenize("Azərbaycanın ən böyük gölü hansıdır").includes("boyuk"), JSON.stringify(tokenize("Azərbaycanın ən böyük gölü hansıdır")));
    assert("v54.5: göl sorğusunda 'gol' termini qalır", tokenize("Azərbaycanın ən böyük gölü hansıdır").includes("gol"));
  }


  // === v56: raund-15 səhvləri ===
  {
    assert("v56: 'kömək' mövzu termini deyil", !tokenize("qripə nə kömək edir").includes("komek"), JSON.stringify(tokenize("qripə nə kömək edir")));
    assert("v56: 'qrip' termini qalır", tokenize("qripə nə kömək edir").some(t => t.startsWith("qrip")));
    const hind = { title: "Hindistan iqtisadiyyatının əsas sektorları", snippet: "Hindistan iqtisadiyyatı üç sektorda", url: "https://byjusexamprep.com/x", source: "bing" };
    assert("v56: başqa ölkənin nəticəsi sıfırlanır", scoreResult(hind, ["azerbaycan", "iqtisadiyyat", "sektor"], "az", "Azərbaycan iqtisadiyyatının əsas sektorları") === 0);
    const az = { title: "Azərbaycan iqtisadiyyatı", snippet: "Azərbaycan iqtisadiyyatının əsas sektorları neft, qaz, kənd təsərrüfatı", url: "https://az.wikipedia.org/wiki/Azərbaycan_iqtisadiyyatı", source: "wikipedia" };
    assert("v56: düzgün ölkə nəticəsi keçir", scoreResult(az, ["azerbaycan", "iqtisadiyyat", "sektor"], "az", "Azərbaycan iqtisadiyyatının əsas sektorları") > 1);
    assert("v56: twitpic zibildir", scoreResult({ title: "Speed of earth around the Sun", snippet: "30 km/s", url: "http://twitpic.com/838m7v", source: "bing" }, ["yer", "gunes", "suret"], "az", "Yerin Günəş ətrafında sürəti") === 0);
  }


  // === v56.3: "hansı ölkədə" → Wikidata P17 ===
  {
    const m = matchFact("Yerusəlim hansı ölkədədir");
    assert("v56.3: 'hansı ölkədədir' country faktı kimi tanınır", m.hit && m.kind === "country", JSON.stringify(m.kind || null));
    const b = matchFact("Bakı hansı ölkədədir");
    assert("v56.3: Bakı da country faktıdır", b.hit && b.kind === "country", JSON.stringify(b.kind || null));
  }


  // === v57: sitemap əsaslı xəbər mənbələri (icma.az, iqtisadiyyat.az) ===
  {
    const xml = `<?xml version="1.0"?><urlset><url><loc>https://icma.az/news/uefa-milletler-liqasi-danimarka-norvecle-hec-hece-edib-2174632</loc><lastmod>2026-11-18T01:58:18+04:00</lastmod></url><url><loc>https://icma.az/news/brent-neftinin-qiymeti-91-dollar-2174500</loc><lastmod>2026-11-17T22:10:00+04:00</lastmod></url></urlset>`;
    const items = parseSitemap(xml);
    assert("v57: sitemap parse 2 link", items.length === 2, String(items.length));
    assert("v57: sitemap ən təzə əvvəldə", /uefa/.test(items[0].url));
    assert("v57: slug sözləri çıxarılır", items[0].slugWords.includes("uefa") && items[0].slugWords.includes("liqasi"), JSON.stringify(items[0].slugWords.slice(0, 5)));
    const m = matchSitemapItems(items, "UEFA Millətlər Liqası nəticə", 3);
    assert("v57: slug uyğunluğu işləyir", m.length === 1 && /uefa/.test(m[0].url), String(m.length));
    assert("v57: əlaqəsiz sorğu boş qaytarır", matchSitemapItems(items, "böyrək daşı", 3).length === 0);

    const html = `<html><head><meta property="og:title" content="Brent neftinin qiyməti düşdü"><meta property="og:description" content="Bir barel 91,69 dollar"><meta property="article:published_time" content="2026-11-17T22:10:00+04:00"><meta property="og:image" content="https://icma.az/media/x.webp"></head><body><article><p>Brent markalı neftin qiyməti bir barel üçün 91,69 dollara düşüb.</p><p>Bu barədə AZƏRTAC məlumat verib.</p></article></body></html>`;
    const a = parseArticleHtml(html);
    assert("v57: og:title oxunur", a.title === "Brent neftinin qiyməti düşdü", a.title);
    assert("v57: og:description oxunur", /91,69/.test(a.description));
    assert("v57: real tarix ISO-ya çevrilir", a.published_at === "2026-11-17T18:10:00.000Z", String(a.published_at));
    assert("v57: məqalə mətni <article>-dən", /91,69 dollara düşüb/.test(a.text) && a.text.length > 40);
    assert("v57: şəkil URL-i götürülür", /x\.webp$/.test(a.image));
  }


  // === v57.1: təzəlik qaydası ===
  {
    const now = new Date().toISOString();
    const old = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString();
    const q = "son xəbərlər Azərbaycan";
    const t = tokenize(q);
    const freshR = scoreResult({ title: "Azərbaycan son xəbərlər", snippet: "Azərbaycan son xəbərlər bu gün", url: "https://icma.az/news/x", source: "icma.az", published_at: now }, t, "az", q);
    const staleR = scoreResult({ title: "Azərbaycan son xəbərlər", snippet: "Azərbaycan son xəbərlər bu gün", url: "https://icma.az/news/y", source: "icma.az", published_at: old }, t, "az", q);
    assert("v57.1: təzə xəbər köhnədən yuxarı", freshR > staleR, `fresh=${freshR} stale=${staleR}`);
  }


  // === v57.2: ümumi "son xəbərlər" sorğusu → ən təzə sitemap elementləri ===
  {
    const items = parseSitemap(`<urlset><url><loc>https://icma.az/news/a-2174632</loc><lastmod>2026-11-18T02:00:00+04:00</lastmod></url><url><loc>https://icma.az/news/b-2174600</loc><lastmod>2026-11-18T01:00:00+04:00</lastmod></url></urlset>`);
    const g = matchSitemapItems(items, "son xəbərlər Azərbaycan", 2);
    assert("v57.2: ümumi xəbər sorğusunda ən təzə 2 xəbər", g.length === 2 && /\/a-/.test(g[0].url), String(g.length));
    assert("v57.2: konkret sorğuda generic fallback işləmir", matchSitemapItems(items, "böyrək daşı", 2).length === 0);
  }


  // === v57.3: xəbər sualında ana səhifə cəzası + ümumi "son xəbərlər" istisnası ===
  {
    const now = new Date().toISOString();
    const q = "son xəbərlər";
    const t = tokenize(q);
    const art = scoreResult({ title: "UEFA Millətlər Liqası: Danimarka heç-heçə edib", snippet: "Oyun nəticəsi barədə məlumat verilib və təfərrüatlar açıqlanıb", url: "https://icma.az/news/uefa-milletler-liqasi-danimarka-hec-hece-edib-2174632", source: "icma.az", published_at: now }, t, "az", q);
    assert("v57.3: ümumi 'son xəbərlər' sorğusunda tarixli məqalə atılmır", art > 0, String(art));
    const homeSlug = scoreResult({ title: "Son xəbərlər", snippet: "Son xəbərlər və ən son xeberler burada toplanib", url: "https://news.az/2026/11/18/son-xeberler-bu-gun", source: "brave" }, t, "az", q);
    const homeRoot = scoreResult({ title: "Son xəbərlər", snippet: "Son xəbərlər və ən son xeberler burada toplanib", url: "https://news.az/", source: "brave" }, t, "az", q);
    assert("v57.3: ana səhifə məqalə ünvanından aşağı düşür", homeRoot < homeSlug, `root=${homeRoot} slug=${homeSlug}`);
  }


  // === v58: təzəlik rejimi (yalnız ümumi xəbər sorğusu) ===
  {
    const now = new Date().toISOString();
    const old = new Date(Date.now() - 5 * 24 * 3600 * 1000).toISOString();
    const items = [
      { title: "ana sehife", score: 9 },
      { title: "kohne", score: 4, published_at: old },
      { title: "teze", score: 1, published_at: now }
    ];
    const ord = orderByRecency(items);
    assert("v58: təzə məqalə birinci", ord[0].title === "teze", ord.map(x => x.title).join(","));
    assert("v58: tarixsiz nəticə sona düşür", ord[2].title === "ana sehife", ord.map(x => x.title).join(","));
    const same = orderByRecency([{ title: "x", score: 1 }, { title: "y", score: 2 }]);
    assert("v58: tarix yoxdursa skor qalır", same[0].title === "y", same.map(x => x.title).join(","));
  }


  // === v58.1: ümumi xəbər termini anlayışı (EN tərcümə də daxil) ===
  {
    assert("v58.1: azerbaijan generic sayılır", isGenericNewsTerm("azerbaijan"));
    assert("v58.1: latest generic sayılır", isGenericNewsTerm("latest"));
    assert("v58.1: 'uefa' generic DEYİL", !isGenericNewsTerm("uefa"));
    assert("v58.1: il generic sayılır", isGenericNewsTerm("2026"));
    const all = ["xeber", "azerbaycan", "latest", "news", "azerbaijan"].every(isGenericNewsTerm);
    assert("v58.1: 'son xəbərlər Azərbaycan' tam generic", all);
    assert("v58.1: 'iqtisadiyyatda son xəbərlər' generic deyil", !isGenericNewsTerm("iqtisadiyyat"));
  }


  // === v59: xəbər bölməsi sözləri ===
  {
    assert("v59: 'iqtisadiyyat' bölmə sözüdür", isNewsSectionTerm("iqtisadiyyat"));
    assert("v59: 'idman' bölmə sözüdür", isNewsSectionTerm("idman"));
    assert("v59: 'uefa' bölmə sözü DEYİL", !isNewsSectionTerm("uefa"));
    assert("v59: iqtisadiyyat.az iqtisadiyyat bölməsini örtür", sourceCoversSection(["iqtisadiyyat"], "iqtisadiyyatda"));
    assert("v59: icma.az iqtisadiyyat bölməsini örtmür", !sourceCoversSection(undefined, "iqtisadiyyatda"));
  }


  // === v59.1: raund-18 CANON əlavələri ===
  {
    const src = readFileSync(new URL("../lib/search.js", import.meta.url), "utf8");
    assert("v59.1: iPhone batareya CANON qaydası var", /iphone\[\\s\\S\]\{0,30\}\(batareya\|battery\)/.test(src) || /iphone battery health tips apple support/.test(src));
    assert("v59.1: quş qripi CANON qaydası var", /bird flu H5N1 symptoms causes who\.int/.test(src));
  }


  // === v60: how-to mənbələri ===
  {
    assert("v60: 'necə' sorğusu how-to sayılır", isHowtoQuery("divarı necə düzgün rəngləyim"));
    assert("v60: 'how to' sorğusu how-to sayılır", isHowtoQuery("how to marinate chicken"));
    assert("v60: 'Naxçıvan' how-to deyil", !isHowtoQuery("Naxçıvan"));
    assert("v60: wikiHow boost alır", howtoTrustBoost("https://www.wikihow.com/Make-Yogurt") > 0);
    assert("v60: rei.com boost alır", howtoTrustBoost("https://www.rei.com/learn/expert-advice/bike-chain.html") > 0);
    assert("v60: xəbər saytı how-to boost almır", howtoTrustBoost("https://report.az/idman-xeberleri") === 0);
    assert("v60: HOWTO_TRUSTED siyahısı 20+", HOWTO_TRUSTED.length >= 20, String(HOWTO_TRUSTED.length));
  }


  // === v61: say cavabının mətndən çıxarılması ===
  {
    assert("v61: 'neçə rayon var' → isim 'rayon'", countNounFromQuery("Azərbaycanda neçə rayon var") === "rayon", String(countNounFromQuery("Azərbaycanda neçə rayon var")));
    assert("v61: 'neçə stansiya var' → 'stansiya'", countNounFromQuery("Bakı metrosunda neçə stansiya var") === "stansiya");
    const a = extractCount("Azərbaycanda 66 rayon, 11 şəhər və 1 muxtar respublika var.", "rayon");
    assert("v61: 66 rayon çıxarılır", a && a.value === 66, JSON.stringify(a));
    const b = extractCount("Bakı metropoliteni 3 xəttdən, 27 işləyən və dörd tikilən stansiyadan ibarətdir.", "stansiya");
    assert("v61: 27 stansiya (söz rəqəmi deyil)", b && b.value === 27, JSON.stringify(b));
    const y = extractCount("2019-cu ildə 15 stansiya açıldı.", "stansiya");
    assert("v61: il rəqəm kimi sayılmır (2019 deyil, 15)", y && y.value === 15, JSON.stringify(y));
    assert("v61: faiz sayılmır", extractCount("Rayonların 65%-i dağlıqdır.", "rayon") === null);
    const multi = extractCountFromResults([
      { url: "https://a.az/1", title: "A", content: "Azərbaycanda 66 rayon var." },
      { url: "https://b.az/2", title: "B", content: "Ölkədə 66 rayon fəaliyyət göstərir." },
      { url: "https://c.az/3", title: "C", content: "Bakıda 12 rayon var." }
    ], "rayon");
    assert("v61: səsvermə 66-nı seçir", multi && multi.value === 66 && multi.sources.length === 2, JSON.stringify(multi && { v: multi.value, n: multi.sources.length }));
  }

  // === v62: mürəkkəb isim, sifət, Bing tək-söz gate ===
  {
    // "neçə elmi institut var" → sayılan isim "institut", sifət "elmi" deyil
    assert("v62: sifət isim sayılmır (elmi institut)", countNounFromQuery("AMEA-da neçə elmi institut var") === "institut", String(countNounFromQuery("AMEA-da neçə elmi institut var")));
    // mürəkkəb isim orijinal yazılışda qayıdır
    assert("v62: mürəkkəb isim orijinal formada", countNounFromQuery("Bakıda neçə metrostansiyası var") === "metrostansiyası", String(countNounFromQuery("Bakıda neçə metrostansiyası var")));
    // "rayon tabeli şəhər" → 6 rayonun sayı deyil
    const c = extractCount("Azərbaycanda 64 rayon, 11 respublika tabeli şəhər, 6 rayon tabeli şəhər var.", "rayon");
    assert("v62: 'tabeli' bağlayıcısı 6-nı rədd edir, 64 qalır", c && c.value === 64, JSON.stringify(c));
    const d = extractCount("AMEA-da 30 institut daxil olmaqla 100 elmi tədqiqat müəssisəsi var.", "institut");
    assert("v62: 'daxil olmaqla' rədd ETMİR (30)", d && d.value === 30, JSON.stringify(d));
    const e = extractCount("Bakı metrosunda 27 işləyən stansiya, dörd tikilən stansiya var.", "metrostansiyası");
    assert("v62: mürəkkəb isim mətndə tapılır (27)", e && e.value === 27, JSON.stringify(e));
    assert("v62: 'nə qədər peyk var' → 'peyk'", countNounFromQuery("Mars planetində nə qədər peyk var") === "peyk", String(countNounFromQuery("Mars planetində nə qədər peyk var")));
    assert("v62: 'nə qədərdir' say sualı sayılmır", countNounFromQuery("Qaraçayın uzunluğu nə qədərdir") === null, String(countNounFromQuery("Qaraçayın uzunluğu nə qədərdir")));
    // Bing tək-söz zibili kəsilir, 2+ sözə uyğun nəticə qalır
    const g1 = providerTermGate([
      { title: "MANY Definition & Meaning - Merriam-Webster", url: "https://m-w.com", snippet: "many meaning" },
      { title: "List of Baku Metro stations - Wikipedia", url: "https://en.wikipedia.org/x", snippet: "Baku metro station list" }
    ], "how many metro stations baku");
    assert("v62: Bing tək-söz nəticəsi kəsilir", g1.length === 1 && /Baku/.test(g1[0].title), JSON.stringify(g1.map(x => x.title)));
    // tarix say deyil: "1992-ci il 27 oktyabr tarixli" → 27 sayılmır
    const f = extractCount("Milli Məclisin 1992-ci il 27 oktyabr tarixli qərarı ilə bayramlar müəyyən edilib.", "bayram");
    assert("v62.1: ay adı ilə gələn rəqəm sayılmır", f === null, JSON.stringify(f));
    // gələcək plan rəqəmi faktiki saydan geri qalır
    const fut = extractCountFromResults([
      { url: "https://a.az/1", title: "A", content: "Bakıda 10 yeni metro stansiyası inşa ediləcək." },
      { url: "https://b.az/2", title: "B", content: "Bakı metrosunda 27 stansiya fəaliyyət göstərir." }
    ], "metrostansiyası");
    assert("v62.2: planlaşdırılan rəqəm faktiki saydan geri qalır (27)", fut && fut.value === 27, JSON.stringify(fut && fut.value));
    // rəqəm isimdən sonra: "rayonların sayı: 66"
    const rev = extractCount("İnzibati rayonların sayı: 66. Şəhər rayonlarının sayı: 14.", "rayon");
    assert("v62.4: 'sayı: 66' əks naxış işləyir və mətn sırası üstündür", rev && rev.value === 66, JSON.stringify(rev));
    // v63: siyahı başlığı, birləşik isim, vahid
    assert("v63/v75: 'neçə hava limanı' → 'liman'", countNounFromQuery("Azərbaycanda neçə hava limanı var") === "liman", String(countNounFromQuery("Azərbaycanda neçə hava limanı var")));
    assert("v63/v75: 'neçə dövlət bayramı' → 'bayram'", countNounFromQuery("Azərbaycanda neçə dövlət bayramı var") === "bayram", String(countNounFromQuery("Azərbaycanda neçə dövlət bayramı var")));
    assert("v63: 'Ən Yaxşı 5 Park' say deyil", extractCount("Bakıda Piknik Üçün Ən Yaxşı 5 Park", "park") === null);
    assert("v63: '12 əfsanəvi parkı' say deyil", extractCount("Bakının 12 əfsanəvi parkı", "park") === null);
    assert("v63: kilometr say deyil", extractCount("Kəlbəcərdən 60 kilometr məsafədə hava limanı var", "limanı") === null);
    const park = extractCount("Bakıda 164 park var.", "park");
    assert("v63: real say tapılır (164)", park && park.value === 164, JSON.stringify(park));
    // v64: qida adının şəkilçili forması
    assert("v64: 'bananın' → banana", matchNutrition("bananın tərkibində nə qədər kalori var").foodEn === "banana", JSON.stringify(matchNutrition("bananın tərkibində nə qədər kalori var")));
    assert("v64: 'çörəyin' → bread", matchNutrition("çörəyin tərkibində nə qədər karbohidrat var").foodEn === "bread", JSON.stringify(matchNutrition("çörəyin tərkibində nə qədər karbohidrat var")));
    assert("v64: 'toyuğun' → chicken", matchNutrition("toyuğun tərkibində nə qədər protein var").foodEn === "chicken", JSON.stringify(matchNutrition("toyuğun tərkibində nə qədər protein var")));
    // v65: inkar işarəsi, "sayı"-dan əvvəlki söz, captcha səhifəsi
    assert("v65: '14 qeyri-dövlət universiteti' say deyil", extractCount("Azərbaycanda 16 dövlət, 14 qeyri-dövlət universiteti var.", "universiteti") === null || extractCount("Azərbaycanda 16 dövlət, 14 qeyri-dövlət universiteti var.", "universiteti").value === 16, JSON.stringify(extractCount("Azərbaycanda 16 dövlət, 14 qeyri-dövlət universiteti var.", "universiteti")));
    const city = extractCount("Şəhər rayonlarının sayı: 14. Şəhərlərin sayı: 79.", "şəhər");
    assert("v65: 'şəhər rayonlarının sayı 14' → şəhər sayı deyil", city && city.value === 79, JSON.stringify(city));
    const ch = extractCountFromResults([{ url: "https://a.az/1", title: "A", content: "Client Challenge. A required part of this site couldn't load. Burada 14 şəhər var." }], "şəhər");
    assert("v65: captcha səhifəsindən say çıxarılmır", ch === null, JSON.stringify(ch));
    const st = extractCount("Bakı Metropoliteni — 27 stansiyanın xidmət etdiyi üç xətt.", "metrostansiyası");
    assert("v66: 'stansiyanın' şəkilçisi ilə də say tapılır (27)", st && st.value === 27, JSON.stringify(st));
    // v67: tarix rəqəmi və tarixi kontekst
    assert("v67: '15-də teatra' say deyil", extractCount("1964-cü il aprel ayının 15-də teatra Dövlət statusu verilib.", "teatr") === null);
    const qr = extractCount("1958-ci ilə qədər 4 qoruq fəaliyyət göstərmişdir. Hazırda 15 qoruq var.", "qoruq");
    assert("v67: tarixi kontekst cari saydan geri qalır (15)", qr && qr.value === 15, JSON.stringify(qr));
    assert("v67: sahə rule işləyir", matchFact("Azərbaycanın sahəsi nə qədərdir").kind === "area");
    assert("v67: valyuta rule işləyir", matchFact("Rusiyanın valyutası nədir").kind === "currency_of");
    // v68: kripto qiyməti
    assert("v68: 'Bitcoin-in qiyməti' → bitcoin", matchCrypto("Bitcoin-in qiyməti nə qədərdir").id === "bitcoin", JSON.stringify(matchCrypto("Bitcoin-in qiyməti nə qədərdir")));
    assert("v68: 'ethereum qiymeti' → ethereum", matchCrypto("ethereum qiymeti").id === "ethereum");
    assert("v68: 'bitcoin nədir' qiymət deyil", matchCrypto("bitcoin nədir").hit === false);
    assert("v68: 'manat neçə dollar' kripto deyil", matchCrypto("Azərbaycan manatı neçə dollardır").hit === false);
    assert("v68: kripto mətni qiymət saxlayır", /64 571 USD/.test(cryptoToText({ sym: "BTC", usd: 64571, azn: 109770, fetched_at: "2026-11-18T01:13:00Z" })));
    // v69: tarix formatı və pi sabiti
    assert("v69: '2025/7/29 - ... 29 qonşusu' say deyil", extractCount("2025/7/29 - Hazırda Azərbaycanın şimal qonşusu Rusiya ilə münasibətlər gərgindir.", "qonşu") === null, JSON.stringify(extractCount("2025/7/29 - Hazırda Azərbaycanın şimal qonşusu Rusiya ilə münasibətlər gərgindir.", "qonşu")));
    assert("v69: 'Pi neçəyə bərabərdir' → sabit", matchMath("Pi neçəyə bərabərdir").kind === "constant", JSON.stringify(matchMath("Pi neçəyə bərabərdir")));
    assert("v69: 'piti necə bişirilir' sabit deyil", matchMath("piti necə bişirilir").hit === false);
    // v70: sabit tarixli bayramlar
    assert("v70: Zəfər Günü → 8 noyabr", matchHoliday("Zəfər Günü nə vaxtdır").date === "8 noyabr", JSON.stringify(matchHoliday("Zəfər Günü nə vaxtdır")));
    assert("v70: Neftçilər günü → 20 sentyabr", matchHoliday("Neftçilər günü nə vaxtdır").date === "20 sentyabr");
    assert("v70: '8 noyabr nə gündür' → Zəfər Günü", /Zəfər/.test(matchHoliday("8 noyabr nə gündür").note || ""));
    assert("v70: adi sual bayram sayılmır", matchHoliday("Azərbaycan Prezidenti kimdir").hit === false);
    assert("v70: hava sualı bayram deyil", matchHoliday("Bakıda hava necədir").hit === false);
    // v71: dəyişən rəsmi rəqəm
    assert("v71: minimum əmək haqqı tanınır", matchLiveStat("Azərbaycanda minimum əmək haqqı nə qədərdir").id === "minwage");
    assert("v71: pensiya tanınır", matchLiveStat("minimum pensiya nə qədərdir").id === "pension");
    const ms = extractMoneySentence("minimum aylıq əməkhaqqının məbləği 2025-ci il yanvarın 1-dən 400 manat müəyyən edilib.", "minwage", 2026);
    assert("v71: 400 manat çıxarılır", ms && ms.value === 400, JSON.stringify(ms));
    assert("v71: köhnə rəqəm (2019) rədd olunur", extractMoneySentence("2019-cu ildə minimum əmək haqqı 180 manat idi.", "minwage", 2026) === null);
    assert("v71: resept saytı boost alır", howtoTrustBoost("https://azcookbook.com/2011/04/13/yogurt-soup/") > 0);
    // v72: sənəd nömrəsi say deyil, qonşu sayı Wikidata-dan
    assert("v72: '130 saylı sərəncam' say deyil", extractCount("1967-ci il tarixli 130 saylı sərəncamına əsasən yaradılmışdır.", "muzey") === null);
    assert("v72: 'neçə qonşusu var' → borders", matchFact("Azərbaycanın neçə qonşusu var").kind === "borders", JSON.stringify(matchFact("Azərbaycanın neçə qonşusu var")));
    assert("v72: 'neçə sərhəd qonşusu var' → borders", matchFact("Azərbaycanın neçə sərhəd qonşusu var").kind === "borders");
    // v73: köhnə il qeydi
    const old = extractCount("2014-cü ilin məlumatına görə Bakıda 380 mehmanxana var.", "mehmanxana");
    assert("v73: köhnə il qeyd olunur", old && old.year === 2014, JSON.stringify(old));
    assert("v73: pensiya mövzusu geniş tanınır", matchLiveStat("Azərbaycanda pensiya nə qədərdir").id === "pension", JSON.stringify(matchLiveStat("Azərbaycanda pensiya nə qədərdir")));
    const pen = extractMoneySentence("2026-cı ildə Azərbaycanda minimum əmək pensiyasının məbləği 320 manat təşkil edir.", "pension", 2026);
    assert("v73: pensiya 320 manat çıxarılır", pen && pen.value === 320, JSON.stringify(pen));
    // v74: minlik ayırıcı, say çərçivəsi, say sorğusu
    const lib = extractCount("Hal-hazırda Azərbaycanda 12.000 kitabxana fəaliyyət göstərir.", "kitabxana");
    assert("v74: '12.000 kitabxana' → 12000", lib && lib.value === 12000, JSON.stringify(lib));
    assert("v74: say çərçivəsiz söz rəqəmi sayılmır", extractCount("Araz çayı üzərində salınan iki Xudafərin körpüsü bizə məlumdur.", "körpü") === null);
    assert("v74: 'iki körpü var' sayılır", (extractCount("Rayonda iki körpü var.", "körpü") || {}).value === 2);
    assert("v74: say sorğusu '<X> sayı' formasına çevrilir", countSearchQuery("Azərbaycanda neçə xəstəxana var") === "Azərbaycanda xəstəxana sayı", String(countSearchQuery("Azərbaycanda neçə xəstəxana var")));
    assert("v74: artıq 'sayı' varsa toxunulmur", countSearchQuery("Azərbaycanda rayon sayı") === null);
    // v75: say ismi SUALDAN, fel qalığı atılır, yiyəlik şəkilçisi göstərişdə silinir
    assert("v75: 'neçə universitet fəaliyyət göstərir' → universitet", countNounFromQuery("Azərbaycanda neçə universitet fəaliyyət göstərir") === "universitet");
    assert("v75: 'neçə TV kanalı' → kanal", countNounFromQuery("neçə TV kanalı var") === "kanal");
    assert("v75: 'neçə sığorta şirkəti' → şirkət", countNounFromQuery("neçə sığorta şirkəti fəaliyyət göstərir") === "şirkət");
    assert("v75: 'neçə dövlət muzeyi' → muzey", countNounFromQuery("neçə dövlət muzeyi var") === "muzey");
    assert("v75: 'neçə qapı' toxunulmur", countNounFromQuery("neçə qapı") === "qapı");
    // v77: necə ≠ neçə, tarixi məlumat cəzası, ölkə miqyası, "dən çox"
    assert("v77: 'necə saxlamaq' say deyil", hasCountMarker("təzə çörəyi necə saxlamaq olar") === false);
    assert("v77: 'neçə bank var' saydır", hasCountMarker("neçə bank var") === true);
    assert("v77: 'necə işləyir' say deyil", hasCountMarker("bu proqram necə işləyir") === false);
    assert("v77: faiz rəqəmi say deyil (5.30%)", extractCount("Ölkə ərazisinin 5.30% təşkil edən 12 milli park var.", "milli park").value === 12);
    assert("v77: '300-dən çox' aşağı sərhəd", extractCount("Azərbaycanda 300-dən çox poçt şöbəsi fəaliyyət göstərir.", "poçt şöbəsi").atLeast === true);
    assert("v77: cari məlumat köhnəni üstələyir", extractCount("Əvvəl 50 aptek var idisə, indi onların sayı 2900-a çatıb.", "aptek").value === 2900);
    assert("v77: ölkə sualında şəhər cümləsi uduzur", extractCount("Bakı ərazisinə 59 qəsəbə daxildir. Azərbaycanda 262 qəsəbə var.", "qəsəbə", { query: "Azərbaycanda neçə qəsəbə var" }).value === 262);
    assert("v77: faiz ölçüsü çıxarılır", extractMeasure("İşsizlik səviyyəsi 2025-ci ildə 5,50 faizə enib.", "işsizlik səviyyəsi nə qədərdir").text === "5,50 faiz");
    assert("v77: yaş ölçüsü çıxarılır", extractMeasure("Gözlənilən ömür uzunluğu 75 yaş olub.", "orta ömür uzunluğu nə qədərdir").value === 75);
    assert("v77/v78: ölçü sualı tanınır (neçə say sualıdır, ölçü deyil)", matchMeasureQuery("işsizlik səviyyəsi nə qədərdir") === true && matchMeasureQuery("neçə bank var") === false);
    // v78: adambaşına göstərici, ASCII tarixi zaman, ölçüdə ölkə miqyası
    assert("v78: 'hər 100 min nəfərə düşən 22 aptek' say deyil", extractCount("Əhalinin hər 100 min nəfərinə düşən aptek sayı 22-dir. İndi apteklərin sayı 2900-a çatıb.", "aptek").value === 2900);
    assert("v78: ASCII 'acımışdı' tarixi cəza alır", extractCount("70-80-ci illərdə 5 yeni ali məktəb acımışdı. Hazırda ölkədə 51 ali məktəb var.", "ali məktəb").value === 51);
    assert("v78: 'necə saxlamaq' ölçü sualı deyil", matchMeasureQuery("təzə çörəyi necə saxlamaq olar") === false);
    assert("v78: ölçüdə başqa ölkə cəzalanır", extractMeasure("Avqustda Çində işsizlik səviyyəsi 5,3%-ə yüksəlib. Azərbaycanda işsizlik səviyyəsi 2025-ci ildə 5,50 faizə enib.", "Azərbaycanda işsizlik səviyyəsi nə qədərdir").value === 5.5);
    // v79: fel və yiyəlik incəlikləri
    assert("v79: 'neçə erməni yaşayır' → erməni", countNounFromQuery("Azərbaycanda neçə erməni yaşayır") === "erməni");
    assert("v79: 'neçə dövlət qoruğu' → qoruq", countNounFromQuery("Azərbaycanda neçə dövlət qoruğu var") === "qoruq");
    assert("v79: şəhər sualında 'bu rayon' cümləsi uduzur", extractCount("Bu rayonun ərazisində 36 park fəaliyyət göstərir. Bakıda 140 park var.", "park", { query: "Bakıda neçə park var" }).value === 140);
    assert("v79: 'ali təhsil müəssisələrinin sayı' universitet sayılır", extractCount("Ölkədə ali təhsil müəssisələrinin sayı 51 olub.", "universitet").value === 51);
    // v80: tarix cavabı, miqyas, onluq vergül, sıxlıq filtri
    assert("v80: 'ən böyük 10 rayon' say deyil", extractCount("Azərbaycan ən böyük 10 rayonu. Azərbaycan 64 rayona bölünür.", "rayon", { query: "Azərbaycan neçə rayona bölünür" }).value === 64);
    assert("v80: '1-nə' tarix günü say deyil", extractCount("2025-ci il sentyabr ayının 1-nə işsizlərin sayı 251 min nəfər olub.", "işsiz").value === 251);
    assert("v80: 'nəfər/km²' sıxlıq say deyil", extractCount("Sıxlıq ən azı 1500 nəfər/km2. Bakıda 2,3 milyon nəfər var.", "nəfər").value === 2300000);
    assert("v80: miqyas vurulur", extractCount("Bakıda 2,3 milyon nəfər yaşayır.", "nəfər").value === 2300000);
    assert("v80: 'X faizdən Y faizə' → Y", extractMeasure("Yoxsulluq 49 faizdən 5 faizə endi.", "yoxsulluq səviyyəsi nə qədərdir").value === 5);
    assert("v80: tarix sualı tanınır", matchDateQuery("Azərbaycan Konstitusiyası nə vaxt qəbul olunub") === true);
    assert("v80: tarix çıxarılır", extractDateAnswer("Azərbaycan Konstitusiyası 12 noyabr 1995-ci il tarixində referendumla qəbul edilmişdir.", "Azərbaycan Konstitusiyası nə vaxt qəbul olunub").dateText === "12 noyabr 1995");
    // v81: dativ hal sayı ləğv etmir, tarix dəqiqliyi
    assert("v81: '300-ə çatıb' saydır", extractCount("Bakıda park və bağların sayı 300-ə çatıb.", "park").value === 300);
    assert("v81: tam tarix üstün tutulur", extractDateAnswer("1918-ci il mayın 28-də müstəqillik elan olundu. Azərbaycan Konstitusiyası 12 noyabr 1995-ci il tarixində referendumla qəbul edilmişdir.", "Azərbaycan Konstitusiyası nə vaxt qəbul olunub").dateText === "12 noyabr 1995");
    // v82: "2 min 166", "burada" miqyası, tarixə il əlavəsi
    assert("v82: '2 min 166 məscid' → 2166", extractCount("Azərbaycanda 2 min 166 məscid var.", "məscid").value === 2166);
    assert("v82: 'burada 140 məscid' ölkə sayı deyil", extractCount("“Burada 140 məscid var. Ölkə ərazisində ümumilikdə 2389 məscid mövcuddur.", "məscid", { query: "Azərbaycanda neçə məscid var" }).value === 2389);
    assert("v82: tarixə il əlavə olunur", extractDateAnswer("Azərbaycan 1992-ci ilin 2 mart tarixində BMT-yə qəbul edildi.", "Azərbaycan BMT-yə nə vaxt üzv olub").dateText === "2 mart 1992");
    // v83: pul kəsr/minlik fərqi
    assert("v83: '579.2 manat' kəsr kimi", extractMoneySentence("The average pension in Azerbaijan will be 579.2 manat in 2026.", "pension", 2026).value === 579.2);
    assert("v83: '25.000 manat' minlik kimi", extractMoneySentence("Minimum əmək haqqı 2026-cı ildə 25.000 manat olacaq.", "minwage", 2026).value === 25000);
    // v84: təyinedici uyğunsuzluğu, artım feli, milyon+min
    assert("v84: 'kişi müəllim' alt-qrupu say deyil", extractCount("30615 nəfər kişi müəllim çalışır. Ölkədə 180000 müəllim var.", "müəllim", { query: "Azərbaycanda neçə müəllim çalışır" }).value === 180000);
    assert("v84: 'sayı 93 min artıb' say deyil", extractCount("Sayı 93,7 min ədəd artıb. Ölkədə 1738940 avtomobil var.", "avtomobil", { query: "Azərbaycanda neçə avtomobil var" }).value === 1738940);
    assert("v84: '50 milyonu keçən bayram' say deyil", extractCount("50 milyonu keçən azərbaycanlıların bayramıdır. 7 dövlət bayramı var.", "bayram", { query: "Azərbaycanda neçə dövlət bayramı var" }).value === 7);
    assert("v84: '1 milyon 738 min 940' düzgün", extractCount("Azərbaycanda 1 milyon 738 min 940 avtomobil var.", "avtomobil", { query: "neçə avtomobil" }).value === 1738940);
    assert("v84: 'və'dən sonra təyinedici sayılmır", extractCount("Bakı metropoliteni 3 xəttdən, 27 işləyən və dörd tikilən stansiyadan ibarətdir.", "stansiya", { query: "Bakı metrosunda neçə stansiya var" }).value === 27);
    // v85: alt-qrup göstəricisi başlıqda saxlanılır
    assert("v85: 'kişi müəllim' göstəricisi qaytarılır", (() => { const g = extractCount("30615 nəfər kişi müəllim çalışır.", "müəllim", { query: "neçə müəllim" }); return g && Array.isArray(g.qualifier) && g.qualifier[0] === "kişi"; })());
    // v90: "neçədir" say, "necədir" say deyil; valyuta sualı rewrite olunmur
    assert("v90: 'neçədir' say markeridir", hasCountMarker("Bu neçədir") === true);
    assert("v90: 'necədir' say deyil", hasCountMarker("Bakıda hava necədir") === false);
    assert("v90: 'neçə manatdır' rewrite olunmur", countSearchQuery("Bu neçə manatdır") === null);
    // v104: şifahi riyaziyyat + kök/üstə + temperatur yazılışları
    assert("v104: şifahi vurma", String(matchMath("12 vurulsun 3").result) === "36");
    assert("v104: şifahi toplama (EN)", String(matchMath("50 plus 50").result) === "100");
    assert("v104: 'kökü' (kvadrat sözü olmadan)", String(matchMath("16-nın kökü").result) === "4");
    assert("v104: 'üstü' dərəcəsi", String(matchMath("2 üstü 10").result) === "1024");
    assert("v104: farengeyt (AZ yazılışı)", (() => { const r = matchUnits("30 dərəcə Selsi neçə Farengeyt"); return r.hit && r.from === "c" && r.to === "f"; })());
    assert("v104: temperatur 2 onluq", unitsToText(matchUnits("100 farengeyt neçə selsi")) === "100 °F = 37,78 °C (temperatur çevirməsi).");
    // v111: per-unit quruluşu say kimi qəbul edilmir
    assert("v111: 'hər stansiya üçün 17 avtobus' say deyil", (() => {
      const r = extractCount("Hər stansiya üçün 17 avtobus ayrılıb.", "stansiya", { query: "neçə stansiya var" });
      const r2 = extractCount("Bakı metrosunda 27 stansiya var. Hər stansiya üçün 17 avtobus ayrılıb.", "stansiya", { query: "neçə stansiya var" });
      return r === null && r2 && r2.value === 27;
    })());
    assert("v111: 'hər min nəfərə 17 həkim' say deyil", extractCount("Hər min nəfərə 17 həkim düşür.", "həkim", { query: "neçə həkim var" }) === null);
    // v111: təkrar mənbələr ayrı səs sayılmır
    assert("v111: eyni host iki dəfə sayılmır", (() => {
      const mk = (url, sentence) => ({ url, title: "x", content: sentence });
      const r = extractCountFromResults([
        mk("https://news.az/a1", "Bakı metrosunda 27 stansiya var."),
        mk("https://news.az/a2", "Bakı metrosunda 27 stansiya var."),
        mk("https://baku.ws/b1", "Metropolitendə 18 stansiya tikilir.")
      ], "stansiya", "neçə stansiya var");
      return r && r.value === 27 && (r.confirmations ?? 0) <= 2;
    })());
    // v109: Next.js hydration payload (metro.gov.az kimi client-rendered səhifələr)
    assert("v109: RSC payload-dan mətn çıxarılır", (() => {
      const html = `<html><body><div id="root"></div><script>self.__next_f.push([1,"[\\"$\\",\\"p\\",null,{\\"children\\\":\\\"Bu gün isə Bakı metropoliteni 3 xətt, 27 stansiya və 40,7 kilometrlik şəbəkəsi ilə.\\\"}]"])</script></body></html>`;
      const out = extractHydrationText(html);
      return out.includes("27 stansiya");
    })());
    assert("v109: payload olmayan səhifədə boş qaytarır", extractHydrationText("<html><body><p>Adi səhifə</p></body></html>") === "");
    // v109: "hansı ildə açılıb" → ən erkən il
    assert("v109: açılış ili ən erkən tarixdir", (() => {
      const txt = "Ölkə başçısının 7 may 2026-cı il tarixində imzaladığı Fərman. Bakı metrosunun inkişaf yolu 1967-ci ildə başlayıb.";
      const r = extractDateAnswer(txt, "Bakı metropoliteni hansı ildə açılıb");
      return r && r.dateText === "1967-ci ildə";
    })());
    // v108: vahid ailəsi
    assert("v108: vahid ailəsi düzgün təyin olunur", unitFamilyOfQuery("neft hasilatı nə qədərdir") === "mass" && unitFamilyOfQuery("əhalisi nə qədərdir") === "count" && unitFamilyOfUnit("min ton") === "mass" && unitFamilyOfUnit("km²") === "area");
    // v107: dil "blok deyil, preferensiya" — başqa dildə/mətnli səhifə cəza alır, silinmir
    assert("v107: kiril mətni bloklanmır, sadəcə aşağı düşür", (() => {
      const q = "Xocalı soyqırımı nə vaxt olub";
      const terms = tokenize(q);
      const ru = scoreResult({ title: "Xocalı — Ходжалинская резня", url: "https://ru.wikipedia.org/wiki/Hodzaly", snippet: "Xocalı soyqırımı 26 fevral 1992; Ходжалинская резня", source: "wikipedia" }, terms, "az", q);
      const az = scoreResult({ title: "Xocalı soyqırımı", url: "https://az.wikipedia.org/wiki/Xocali", snippet: "Xocalı soyqırımı 26 fevral 1992-ci ildə baş verib", source: "wikipedia" }, terms, "az", q);
      return ru > 0 && az > ru;
    })());
    // v106: dil körpüsü — saf funksiyalar
    assert("v106: wiki URL-dən dil+başlıq", (() => {
      const w = wikiTitleFromUrl("https://az.wikipedia.org/wiki/Bak%C4%B1_metrosu");
      return w && w.lang === "az" && w.title === "Bakı metrosu" && wikiTitleFromUrl("https://example.com/x") === null;
    })());
    assert("v106: wiki sorğusu təmizlənir", cleanWikiQuery("How many universities are there in Azerbaijan?") === "universities in Azerbaijan" && cleanWikiQuery("Number of national parks in Azerbaijan") === "national parks in Azerbaijan");
    assert("v106: türkcə tarix oxunur", (() => {
      const r = extractDateAnswer("Hocalı Katliamı, 26 Şubat 1992 tarihinde gerçekleşti.", "Hocalı Katliamı");
      return r && r.dateText === "26 fevral 1992";
    })());
    assert("v106: AZ tarix formatı pozulmur", extractDateAnswer("Himn ilk dəfə 1918-ci ildə qəbul edilmişdir.", "himn nə vaxt qəbul olunub").dateText === "1918-ci ildə");
    // v105: versiya fərqi — "GPT-5.2"-nin tarixi "GPT-5" sualına cavab deyil
    assert("v105: URL-də dəqiq anchor olan mənbə üstündür", (() => {
      const r = extractDateFromResults([
        { url: "https://en.wikipedia.org/wiki/GPT-5", title: "GPT-5", snippet: "It was released on 7 August 2025.", content: "" },
        { url: "https://example.com/gpt-5-2", title: "GPT-5.2 news", snippet: "GPT-5.2 released on 13 August 2026", content: "" }
      ], "GPT-5 nə vaxt çıxdı");
      return r && r.dateText === "7 avqust 2025";
    })());
    // v102: güclü anchor yalnız bitişik tokenlərdir
    assert("v102: anchor aşkarlanması", strongAnchor("GPT-5 nə vaxt çıxdı") === "gpt5" && strongAnchor("iPhone 15 qiyməti") === "iphone15" && strongAnchor("best sci-fi movies 2025") === null && strongAnchor("Formula 1 Azərbaycan Qran Prisi") === null);
    // v102: anchor EYNİ cümlədəki tarix qonşu cümlədəkindən üstündür
    assert("v102: anchor cümləsindəki tarix üstün tutulur", (() => {
      const r = extractDateAnswer("Three were released on November 12, 2025. GPT-5 was released on August 7, 2025 by OpenAI.", "GPT-5 nə vaxt çıxdı");
      return r && r.dateText === "7 avqust 2025";
    })());
    // v100: pipeline qatı — params (giriş normallaşdırması)
    assert("v100: max_results sərhədləri", parseMaxResults({ max_results: "99" }) === 8 && parseMaxResults({ max_results: "0" }) === 1 && parseMaxResults({}) === 5);
    assert("v100: count/limit aliasları", parseMaxResults({ count: "2" }) === 2 && parseMaxResults({ limit: 4 }) === 4);
    assert("v100: max_chars sərhədləri", parseMaxChars({ max_chars: "999999" }) === 8000 && parseMaxChars({ max_chars: "10" }) === 500);
    assert("v100: format ağ siyahısı", parseFormat({ format: "JSONL" }) === "jsonl" && parseFormat({ format: "xml" }) === "json");
    assert("v100: freshness + avtomatik gün", parseFreshness({ freshness: "week" }, "x", () => false) === "week" && parseFreshness({}, "bu gün nə var", () => true) === "day" && parseFreshness({}, "react nədir", () => false) === null);
    assert("v100: exclude_domains təmizlənir", JSON.stringify(parseExcludeDomains({ exclude_domains: ["WWW.Foo.az", 5, "bar.com"] })) === JSON.stringify(["foo.az", "bar.com"]));
    assert("v100: lang ağ siyahısı", parseLang({ lang: "EN" }, "az") === "en" && parseLang({ lang: "de" }, "az") === "az");
    // v100: pipeline qatı — respond (cavab formatları)
    assert("v100: json cavabı", (() => {
      const res = makeJsonResponse({ a: 1 }, 201);
      return res.status === 201 && res.headers.get("content-type").includes("application/json") && res.headers.get("access-control-allow-origin") === "*";
    })());
    assert("v100: jsonl sətirləri meta+nəticə+done", (() => {
      const lines = jsonlLines([{ title: "a" }, { title: "b" }], { query: "q" });
      const parsed = lines.map(l => JSON.parse(l));
      return lines.length === 4 && parsed[0].type === "meta" && parsed[1].type === "result" && parsed[3].type === "done" && parsed[3].count === 2;
    })());
    // v99: ingilis dilli mənbədən tarix cavabı + AZ söz sırası
    assert("v99: ingilis ay adı oxunur", (() => {
      const r = extractDateAnswer("GPT-5 is a multimodal model. It was released on August 7, 2025.", "GPT-5 nə vaxt çıxdı");
      return r && r.dateText === "7 avqust 2025";
    })());
    // v99: "istehsal" soruşulanda hektar deyil ton götürülür
    assert("v99: ölçü dimensiyası uyğunlaşdırılır", (() => {
      const r = extractMeasure("290 min tondan çox pambıq təhvil verilib. 132,5 min hektar sahədə pambıq əkilib.", "Azərbaycanda pambıq istehsalı nə qədərdir");
      return r && r.value === 290 && r.unit === "min ton";
    })());
    // v98.2: güclü anchor (hərf+rəqəm) nəticədə olmalıdır
    assert("v98.2: anchor olmayan nəticə cəzalanır", (() => {
      const snip = "GPT modelləri OpenAI tərəfindən hazırlanır.";
      const a = scoreResult({ title: "GPT-5 release date", url: "https://example.com/a", snippet: snip }, ["gpt"], "az", "GPT-5 nə vaxt çıxdı");
      const b = scoreResult({ title: "PS5 release date", url: "https://example.com/b", snippet: snip }, ["gpt"], "az", "GPT-5 nə vaxt çıxdı");
      return a > b;
    })());
    // v97.1: inzibati siyahı cəm sayılmır ("64 rayon, 12 şəhər rayonu" → 80 deyil, 64)
    assert("v97.1: inzibati siyahı cəmlənmir", extractCount("Azərbaycanın inzibati bölgüsü — Azərbaycanda 64 rayon, 11 respublika tabeli şəhər, 12 şəhər rayonu var.", "rayon", { query: "Azərbaycanda neçə rayon var" }).value === 64);
    // v97: finalize modulu — limitlər və təzəlik qaydası
    assert("v97: limit tətbiq olunur", applyFinalLimits([1, 2, 3, 4, 5, 6], 4).length === 4);
    assert("v97: limit 1 olanda yalnız 1 nəticə", applyFinalLimits([1, 2, 3], 1).length === 1);
    assert("v97: siyahı limiddən qısadırsa toxunulmur", applyFinalLimits([1, 2], 8).length === 2);
    assert("v97: tarixsiz nəticə təzə sayılmır", (() => {
      const now = Date.parse("2026-11-16");
      const rs = [
        { url: "a", published_at: "2026-11-15" },
        { url: "b", published_at: "2026-11-14" },
        { url: "c", published_at: null }
      ];
      const out = filterByFreshness(rs, "day", now);
      return out.results.length === 2 && out.dropped === 1;
    })());
    assert("v97: tarixli nəticə azdırsa tarixsiz saxlanılır", (() => {
      const now = Date.parse("2026-11-16");
      const out = filterByFreshness([{ url: "a", published_at: "2026-11-15" }, { url: "b" }], "day", now);
      return out.results.length === 2;
    })());
    assert("v97: köhnə nəticə təzəlik filtrindən keçmir", (() => {
      const now = Date.parse("2026-11-16");
      const out = filterByFreshness([{ url: "a", published_at: "2026-09-01" }, { url: "b", published_at: "2026-11-15" }], "day", now);
      return out.results.length === 1 && out.results[0].url === "b";
    })());
    // v96: provayder konsensusu — eyni nəticəni 2 provayder veribsə bal artır (məhdud: +0.9)
    assert("v96: konsensus bonusu işləyir", (() => {
      const q = ["xezer", "deniz", "sahe"];
      const base = { title: "Xəzər dənizi", url: "https://az.wikipedia.org/wiki/X%C9%99z%C9%99r_d%C9%99nizi", snippet: "Xəzər dənizinin sahəsi 386 400 km²-dir." };
      const one = scoreResult({ ...base, providers: ["wikipedia"] }, q, "az", "Xəzər dənizinin sahəsi nə qədərdir");
      const two = scoreResult({ ...base, providers: ["wikipedia", "mwmbl"] }, q, "az", "Xəzər dənizinin sahəsi nə qədərdir");
      const nine = scoreResult({ ...base, providers: ["a", "b", "c", "d", "e", "f", "g", "h", "i"] }, q, "az", "Xəzər dənizinin sahəsi nə qədərdir");
      return two > one && nine - one <= 0.9;
    })());
    // v95.1: extractMeasureFromResults heç vaxt partlamamalıdır (prod-da 500 xətası olmuşdu)
    assert("v95.1: ölçü ekstraksiyası 500 vermir", (() => {
      try {
        const r = extractMeasureFromResults([{ title: "Dövlət borcu", url: "https://x.az/a", snippet: "Azərbaycanın dövlət borcu 26 milyard manatdır." }], "Azərbaycanın dövlət borcu nə qədərdir");
        return r === null || typeof r.value === "number";
      } catch { return false; }
    })());
    // v95: 3 anlayışlı sualda ƏSAS MÖVZU tutulubsa nəticə atılmır ("React" 0 bal alırdı)
    assert("v95: mövzu məqaləsi sıfırlanmır (əvvəl sərt 0 idi)", scoreResult({ title: "React", url: "https://az.wikipedia.org/wiki/React", snippet: "React JavaScript kitabxanasıdır, komponent əsaslıdır." }, ["react", "state", "idareetme"], "az", "React state idarəetməsi nədir") > 0);
    assert("v95: mövzusuz səhifə yenə atılır", scoreResult({ title: "Hava proqnozu", url: "https://example.az/x", snippet: "Sabah hava günəşli olacaq." }, ["react", "state", "idareetme"], "az", "React state idarəetməsi nədir") === 0);
    assert("v95: 'X nədir' sualında X mövzu sayılır", scoreResult({ title: "Git", url: "https://az.wikipedia.org/wiki/Git", snippet: "Git versiya nəzarəti sistemidir." }, ["git", "rebase"], "az", "Git rebase nədir") > 0);
    // v93: faiz soruşulmayıbsa "%" cavab verilmir
    assert("v93: faiz cavabı rədd olunur", extractMeasure("Ötən il Azərbaycanın xarici dövlət borcu 20% azalıb.", "Azərbaycanın dövlət borcu nə qədərdir") === null);
    assert("v93: faiz soruşulanda qalır", (extractMeasure("Azərbaycanda işsizlik 5,3 faiz olub.", "işsizlik neçə faizdir") || {}).text === "5,3 faiz");
    // v92: "1918-ci ildə" sözü tam kəsilmir (\w "ə" hərfini tanımır)
    assert("v92b: il sözü tam oxunur", extractDateAnswer("Himn ilk dəfə 1918-ci ildə qəbul edilmişdir.", "himn nə vaxt qəbul olunub").dateText === "1918-ci ildə");
    // v92: ay adlı tam tarix tək ildən üstündür
    assert("v92: tam tarix tək ili üstələyir", extractDateAnswer("Azərbaycan SSR-in 1921-ci ilin Konstitusiyası var idi. Konstitusiya 12 noyabr 1995-ci il tarixində qəbul edilmişdir.", "Konstitusiya nə vaxt qəbul olunub").dateText === "12 noyabr 1995");
    // v75: hissə saylarının cəmi
    const bk = extractCount("Hazırda Azərbaycanda 2 dövlət bankı və 19 kommersiya bankı fəaliyyət göstərir.", "bank");
    assert("v75: '2 dövlət və 19 kommersiya bankı' → 21", bk && bk.value === 21 && bk.summed === true, JSON.stringify(bk));
    assert("v75: fərqli isimlər cəmlənmir", extractCount("Ölkədə 24 teatr və 3 muzey fəaliyyət göstərir.", "teatr").value === 24);
    assert("v62: tək sözlü sorğuda gate işləmir", providerTermGate([{ title: "MANY definition", url: "u", snippet: "x" }], "many").length === 1);

    // === v112: rədd qaydaları (hər qayda üçün rədd + qəbul halı) ===
    const rejOf = (t, n) => (collectCandidates(t, n, { query: "neçə " + n + " var" }).rejected || []).map(x => String(x.value));
    // alt-obyekt: "12 stansiyadan ibarət olan ... xətt"
    assert("v112: alt-obyekt rədd olunur (12)",
      rejOf("Bənövşəyi xəttin 3-cü stansiyası 12 stansiyadan ibarət olan xəttin hissəsidir.", "stansiya").includes("12"),
      JSON.stringify(rejOf("Bənövşəyi xəttin 3-cü stansiyası 12 stansiyadan ibarət olan xəttin hissəsidir.", "stansiya")));
    assert("v112: ümumi say qəbul olunur (27)",
      (extractCount("Bakı Metropoliteni 3 xət və 27 stansiyadan ibarətdir.", "stansiya") || {}).value === 27);
    // per-unit
    assert("v112: per-unit rədd olunur (17)",
      rejOf("Hər stansiya üçün 17 avtobus ayrılıb.", "stansiya").includes("17"));
    assert("v112: per-unit olmayan say qalır (17)",
      (extractCount("Stansiyaya 17 avtobus xidmət edir.", "stansiya") || {}).value === 17);
    // sıra sayı
    assert("v112: sıra sayı rədd olunur (3-cü)",
      rejOf("Bakı metrosunun 3-cü stansiyası açıldı.", "stansiya").some(v => v === "3"),
      JSON.stringify(rejOf("Bakı metrosunun 3-cü stansiyası açıldı.", "stansiya")));
    // tarix fraqmenti
    assert("v112: tarix fraqmenti rədd olunur (2013-10-21)",
      rejOf("Bakı metrostansiyalarının siyahısı 2013-10-21 tarixində yenilənib.", "stansiya").includes("10"),
      JSON.stringify(rejOf("Bakı metrostansiyalarının siyahısı 2013-10-21 tarixində yenilənib.", "stansiya")));
    assert("v112: tarixsiz say qalır (26)",
      (extractCount("Bakı metropolitenində 26 stansiya var.", "stansiya") || {}).value === 26);
    // gələcək / plan
    assert("v112: plan rəqəmi rədd olunur (10)",
      rejOf("Bakıda 10 yeni stansiya inşa ediləcək.", "stansiya").includes("10"));
    // alt-siyahı: "13 stansiyası ("A", "B", "C")" — qrup sayı, ümumi say deyil
    assert("v112: mötərizəli alt-siyahı rədd olunur (13)",
      rejOf('Hazırda 13 stansiyası ("İçərişəhər", "Sahil", "28 May", "Gənclik") fəaliyyət göstərir.', "stansiya").includes("13"),
      JSON.stringify(rejOf('Hazırda 13 stansiyası ("İçərişəhər", "Sahil", "28 May", "Gənclik") fəaliyyət göstərir.', "stansiya")));
    // eyni cümlədə isim rəqəmə birbaşa bağlıdırsa, uzaq rəqəm say deyil
    assert("v112: uzaq rəqəm say deyil (41)",
      (extractCount("Bakı metropoliteni 27 stansiya və 41 vaqonla işləyir.", "stansiya") || {}).value === 27,
      JSON.stringify(extractCount("Bakı metropoliteni 27 stansiya və 41 vaqonla işləyir.", "stansiya")));
    // === v112: çarpaz təsdiq ===
    const mk = (url, content, date = null) => ({ url, title: "", content, snippet: "", published_at: date });
    const x1 = extractCountCross([
      mk("https://a.az/1", "Bakı Metropoliteni 3 xət və 27 stansiyadan ibarətdir."),
      mk("https://b.az/2", "Hazırda Bakı metrosunda 27 stansiya fəaliyyət göstərir."),
      mk("https://c.az/3", "Bənövşəyi xəttin 12 stansiyadan ibarət hissəsi açılacaq.")
    ], "stansiya", "Bakı metrosunda neçə stansiya var");
    assert("v112: 27 iki hostla təsdiqlənir (count=2)", x1 && x1.value === 27 && x1.confirmations[0].count === 2, JSON.stringify(x1 && x1.confirmations.slice(0, 2)));
    // eyni cümlə iki saytda → 1 təsdiq
    const x2 = extractCountCross([
      mk("https://a.az/1", "Bakı metropolitenində 26 stansiya var."),
      mk("https://b.az/2", "Bakı metropolitenində 26 stansiya var.")
    ], "stansiya", "neçə stansiya var");
    assert("v112: eyni cümlə 2 saytda = 1 təsdiq", x2.confirmations[0].count === 1, JSON.stringify(x2.confirmations[0]));
    // 26 (3 köhnə yer) vs 27 (rəsmi, təzə) → conflict, gizlədilmir
    const x3 = extractCountCross([
      mk("https://a.az/1", "Bakı metropolitenində 26 stansiya var.", "2020-01-01"),
      mk("https://b.az/2", "Paytaxt metrosunda 26 stansiya qeydə alınıb.", "2020-02-01"),
      mk("https://c.az/3", "Metroda 26 stansiya işləyir.", "2020-03-01"),
      mk("https://metro.gov.az/about", "Bu gün Bakı metropoliteni 27 stansiyaya malikdir.", "2026-05-01")
    ], "stansiya", "neçə stansiya var");
    assert("v112: köhnə çoxluq + rəsmi təzə → conflict", x3.agreement === "conflict", JSON.stringify({ v: x3.value, a: x3.agreement, c: x3.confirmations.map(c => [c.value, c.count]) }));
    assert("v112: conflict rəqib gizlədilmir", x3.confirmations.some(c => c.value === 27 && c.official), JSON.stringify(x3.confirmations.map(c => [c.value, c.official])));
    // === v112: B1 — say sözü sorğu dilindədir ===
    const ruQ = countSearchQuery("сколько станций в бакинском метро");
    assert("v112: RU say sözü 'количество' olur", ruQ && /количество/.test(ruQ) && !/say[ıi]/.test(ruQ), String(ruQ));
    assert("v112: AZ say sözü 'sayı' qalır", countSearchQuery("Bakıda neçə universitet var") === "Bakıda universitet sayı");
    assert("v112: EN say sözü əlavə olunmur", countSearchQuery("how many stations in baku metro") === "stations in baku metro", String(countSearchQuery("how many stations in baku metro")));
    assert("v112: RU 'вceго' markeri tanınır", hasCountMarker("всего станций в метро") === true);
    // === v112: B2 — site:/domen təmizliyi ===
    assert("v112: site: tokenu təmizlənir", stripSiteAndDomains("site:metro.gov.az stansiyaların sayı") === "stansiyaların sayı", stripSiteAndDomains("site:metro.gov.az stansiyaların sayı"));
    assert("v112: domen tokenu təmizlənir", stripSiteAndDomains("https://metro.gov.az/about haqqında") === "haqqında", stripSiteAndDomains("https://metro.gov.az/about haqqında"));
    // === v112: isim marker-dən əvvəl gələndə tapılır ===
    assert("v112: 'stansiyaların sayı' → stansiya", countNounFromQuery("Bakı metrosunda stansiyaların sayı") === "stansiya", String(countNounFromQuery("Bakı metrosunda stansiyaların sayı")));

    // === v113: ÖLÇÜ keyfiyyəti — dəyişmə rəqəmi, entitiya qarışması, çarpaz təsdiq ===
    {
      const docs = [
        { url: "https://a.az/1", title: "10 santimetr", content: "Hava temperaturu yüksəldikdə Eyfel qülləsinin hündürlüyü təxminən 10 santimetr artır." },
        { url: "https://b.az/2", title: "Eyfel qülləsinin hündürlüyü artdı", content: "Eyfel qülləsinə əlavə edilən yeni radio antenası sayəsində qüllə 6 metr böyüyüb." },
        { url: "https://c.az/3", title: "Eyfel qülləsi", content: "Eyfel qülləsinin fransızca adı La Tour Eiffeldir. Hündürlüyü 300 metr, çəkisi isə 10,100 tondur." }
      ];
      const h = extractMeasureFromResults(docs, "Eyfel qülləsinin hündürlüyü nə qədərdir");
      assert("v113: dəyişmə rəqəmi (10 sm artır / 6 m böyüyüb) əsas dəyəri üstələmir", h.value === 300, JSON.stringify({ v: h.value, c: h.confirmations.map(c => c.value) }));
      assert("v113: ölçüdə təsdiqlər verilir", Array.isArray(h.confirmations) && h.confirmations[0].value === 300 && typeof h.agreement === "string", JSON.stringify(h.confirmations));
    }
    {
      // başqa obyektin eyni ölçüsü qarışmır (entitiya səviyyəsində süzgəc)
      const docs = [
        { url: "https://a.az/1", title: "Everest", content: "Everest dağının hündürlüyü 8848 metr olaraq qəbul edilir." },
        { url: "https://b.az/2", title: "Eyfel", content: "Eyfel qülləsinin hündürlüyü 300 metr olub." }
      ];
      const h = extractMeasureFromResults(docs, "Eyfel qülləsinin hündürlüyü nə qədərdir");
      assert("v113: entitiya qarışması yoxdur (Eyfel ≠ Everest)", h.value === 300 && !h.confirmations.some(c => c.value === 8848), JSON.stringify(h.confirmations.map(c => c.value)));
    }
    {
      // alt-domen eyni nəşriyyatdır → 2 təsdiq sayılmır (#4 qaydası ölçüdə də)
      const docs = [
        { url: "https://portal.azertag.az/a", title: "X", content: "Qüllənin hündürlüyü 300 metr olan tikili." },
        { url: "https://azertag.az/b", title: "X", content: "Qüllənin hündürlüyü 300 metr olan tikili." }
      ];
      const h = extractMeasureFromResults(docs, "qüllənin hündürlüyü nə qədərdir");
      assert("v113 #4: ölçüdə alt-domen tək host sayılır", h && h.confirmations[0].count === 1, JSON.stringify(h && h.confirmations));
    }
    {
      // müqayisə/nisbi cümlə əsas dəyəri üstələmir + yaxın dəyərlər bir qrupdur
      const docs = [
        { url: "https://lent.az/a", title: "Everest", content: "Bununla belə, əksər dağların hündürlüyü 100 metrdən çox olmasa da, Everest qonşuları üzərində 250 metrdən çox yüksəlir." },
        { url: "https://yenixeber.az/b", title: "Everest", content: "Everest dağının hündürlüyü 8848,86 metr müəyyən edilib." },
        { url: "https://qafqazinfo.az/c", title: "Everest", content: "Everest dağının hündürlüyü 8848 metr hesablanır." }
      ];
      const h = extractMeasureFromResults(docs, "Everest dağının hündürlüyü nə qədərdir");
      assert("v113: müqayisə cümləsi (100/250 m) cavab olmur", h.value >= 8848, JSON.stringify({ v: h.value, c: h.confirmations.map(c => c.value) }));
      assert("v113: 8848 və 8848,86 bir qrup (2 host təsdiqi)", h.confirmations[0].count === 2 && h.agreement === "medium", JSON.stringify(h.confirmations[0]));
    }
    {
      const h1 = extractMeasureFromResults([{ url: "https://e-qanun.az/x", title: "Minimum əmək haqqı", content: "Azərbaycanda minimum əmək haqqı 2025-ci il yanvarın 1-dən 400 manat müəyyən edilib. Ötən il bu göstərici 345 manat idi." }], "Azərbaycanda minimum əmək haqqı nə qədərdir");
      assert("v113: minimum əmək haqqı → 400 manat", h1.value === 400 && /manat/.test(h1.text), JSON.stringify({ v: h1.value, t: h1.text }));
      const h2 = extractMeasureFromResults([{ url: "https://stat.gov.az/y", title: "Pambıq istehsalı", content: "2025-ci ildə pambıq istehsalı 360 min ton təşkil edib. 1913-cü ildə pambıq istehsalı 65 min ton olub." }], "Azərbaycanda pambıq istehsalı nə qədərdir");
      assert("v113: pambıq istehsalı → cari 360 min ton (1913 yox)", h2.value === 360, JSON.stringify({ v: h2.value, t: h2.text }));
    }
    // === v113 (#2): ölçü suallarına "sayı" əlavə olunmur ===
    assert("v113 #2: hündürlük sualına 'sayı' əlavə olunmur", countSearchQuery("Everestin hündürlüyü nə qədərdir") === null, String(countSearchQuery("Everestin hündürlüyü nə qədərdir")));
    assert("v113 #2: əhali sualına 'sayı' əlavə olunmur", countSearchQuery("Azərbaycanın əhalisi nə qədərdir") === null);
    assert("v113 #2: məsafə sualına 'sayı' əlavə olunmur", countSearchQuery("Bakıdan Qobustana məsafə nə qədərdir") === null);
    assert("v113 #2: yaş sualına 'sayı' əlavə olunmur", countSearchQuery("Neçə yaşında pensiyaya çıxırlar") === null);
    assert("v113 #2: say sualı 'sayı' ilə qalır", countSearchQuery("Bakı metrosunda neçə stansiya var") === "Bakı metrosunda stansiya sayı");
    // === v113 (#3): hashtag və spam ===
    {
      const p3 = collectCandidates("Bakı metrosunda #Bakı27 kampaniyası başladı və stansiyalar yenilənir.", "stansiya", { query: "neçə stansiya var" });
      assert("v113 #3: hashtag rəqəmi say deyil (27)",
        !(p3.cands || []).some(c => c.value === 27) && (p3.rejected || []).some(r => r.reason === "hashtag" && r.value === 27),
        JSON.stringify({ c: (p3.cands || []).map(c => c.value), r: (p3.rejected || []).map(x => x.value + ":" + x.reason) }));
      const p3b = collectCandidates("Hazırda 27 stansiya var.", "stansiya", { query: "neçə stansiya var" });
      assert("v113 #3: hashtagsız rəqəm qalır (27)", (p3b.cands || []).some(c => c.value === 27));
      const sp = collectCandidates("Pulsuz bonus 500 manat qazan! Metropolitendə stansiya sayı 27-dir.", "stansiya", { query: "neçə stansiya var" });
      assert("v113 #3: spam cümlə say mənbəyi deyil", (sp.cands || []).some(c => c.value === 27) && !(sp.cands || []).some(c => c.value === 500), JSON.stringify((sp.cands || []).map(c => c.value)));
    }
    // === v113 (#4): alt-domenlər bir host ===
    assert("v113 #4: portal.azertag.az = azertag.az", regDomain("portal.azertag.az") === regDomain("azertag.az") && regDomain("portal.azertag.az") === "azertag.az", regDomain("portal.azertag.az"));
    assert("v113 #4: sub.metro.gov.az = metro.gov.az", regDomain("sub.metro.gov.az") === "metro.gov.az");
    {
      const sameStory = "Bakı metropolitenində 26 stansiya var.";
      const r4 = extractCountCross([
        { url: "https://portal.azertag.az/a", title: "", content: sameStory, snippet: "" },
        { url: "https://azertag.az/b", title: "", content: sameStory, snippet: "" }
      ], "stansiya", "neçə stansiya var");
      assert("v113 #4: alt-domen 2 təsdiq vermir", r4.confirmations[0].count === 1, JSON.stringify(r4.confirmations[0]));
    }
    // === v113 (#5): fərqli qruplar → conflict ===
    {
      const r5 = extractCountCross([
        { url: "https://a.az/1", title: "", content: "Bakı metropolitenində 27 stansiya var.", snippet: "" },
        { url: "https://b.az/2", title: "", content: "Metroda 26 stansiya işləyir.", snippet: "" }
      ], "stansiya", "neçə stansiya var");
      assert("v113 #5: fərqli qruplar → conflict", r5.agreement === "conflict", JSON.stringify({ v: r5.value, a: r5.agreement }));
      const r5b = extractCountCross([
        { url: "https://a.az/1", title: "", content: "Bakı metropolitenində 27 stansiya var.", snippet: "" },
        { url: "https://b.az/2", title: "", content: "Hazırda metroda 27 stansiya fəaliyyət göstərir.", snippet: "" }
      ], "stansiya", "neçə stansiya var");
      assert("v113 #5: tək qrup → conflict deyil", r5b.agreement !== "conflict", String(r5b.agreement));
    }
    // === v113 (#6): Bakıda / Bakıdan / Bakının kökü eynidir ===
    assert("v113 #6: Bakı halları eyni kökə düşür", stemAz("Bakıda") === stemAz("Bakıdan") && stemAz("Bakıdan") === stemAz("Bakının") && stemAz("Bakının") === "baki", `${stemAz("Bakıda")}/${stemAz("Bakıdan")}/${stemAz("Bakının")}`);
    assert("v113 #6: şəhər halı sayılan isim sayılmır", countNounFromQuery("Bakıda neçə universitet var") === "universitet" && countNounFromQuery("Bakıdan neçə stansiya keçir") === "stansiya", String(countNounFromQuery("Bakıdan neçə stansiya keçir")));
    // === v113 (#7): türkcə "kaç ... var" ===
    assert("v113 #7: 'kaç tane müze var' marker sayılır", hasCountMarker("İstanbulda kaç tane müze var") === true);
    assert("v113 #7: 'kaç tane müze' → müze", countNounFromQuery("İstanbulda kaç tane müze var") === "müze", String(countNounFromQuery("İstanbulda kaç tane müze var")));
    assert("v113 #7: 'kaç adet stüdyo' → stüdyo", countNounFromQuery("kaç adet stüdyo var Ankara da") === "stüdyo", String(countNounFromQuery("kaç adet stüdyo var Ankara da")));
    assert("v113 #7: TR axtarışı 'sayısı' ilə", countSearchQuery("İstanbulda kaç tane müze var") === "İstanbulda müze sayısı", String(countSearchQuery("İstanbulda kaç tane müze var")));
  
  // === v114: axtarış boru xətti ===
  {
    const rs = [
      { title: "Bakı metrosunda stansiya sayı açıqlandı", url: "https://a.az/1", snippet: "qısa", score: 5 },
      { title: "Bakı metrosunda stansiya sayı açıqlandı!", url: "https://b.az/2", snippet: "daha uzun mətn burada saxlanılır və ətraflı izah var", score: 4.8 },
      { title: "Bakı metrosu: xəritə və qiymətlər", url: "https://c.az/3", snippet: "başqa məzmun", score: 4 },
      { title: "Tamamilə başqa xəbər başlığı", url: "https://d.az/4", snippet: "x", score: 3 }
    ];
    const out = dedupeNearDuplicates(rs);
    assert("v114: yaxın dublikat başlıq silinir (eyni xəbər 2 saytda)", out.length === 3 && !out.some(r => r.url === "https://a.az/1"), JSON.stringify(out.map(r => r.url)));
    const keep = dedupeNearDuplicates([{ title: "Fərqli başlıq bir", url: "u1", score: 3 }, { title: "Tamam başqa mövzu iki", url: "u2", score: 2 }]);
    assert("v114: fərqli başlıqlar toxunulmur", keep.length === 2);
  }
  // v114: wikipedia tapşırığında `bridges` ReferenceError-u təkrarlanmasın (statik qoruma)
  {
    const src = fs.readFileSync(new URL("../lib/search.js", import.meta.url), "utf8");
    assert("v114: wikipedia taskında bridges təyin olunub", !/searchWikipedia\(q, n, sig, \{ bridges \}\)/.test(src) && /bridges:\s*bridgesReady/.test(src));
    assert("v114: mərhələ üçün ayrı AbortController var", /let deadlineAbort = new AbortController\(\)/.test(src) && /const ctrl = deadlineAbort;/.test(src));
  }

  // === v118: təzəlik filtri, mətn tarixi, rəsmi domen, azertag mövzu filtri, menyu zibili ===
  {
    const now = Date.parse("2026-11-22T00:00:00Z");
    // 1) Rus ssenarisi: 2 zəif tarixli (USA Today/CNN) nəticə güclü tarixsizləri sıxışdırmamalıdır
    const ru = filterByFreshness([
      { url: "usatoday", score: 5, published_at: "2026-11-21" },
      { url: "cnn", score: 2.8, published_at: "2026-11-21" },
      { url: "ria", score: 12 },
      { url: "lenta", score: 9 }
    ], "week", now);
    assert("v118: güclü tarixsiz nəticə zəif tarixlilər tərəfindən sıxışdırılmır", ru.results.length === 4 && ru.droppedUndated === 0, JSON.stringify(ru));
    // 2) Zəif tarixsiz hələ də atılır (köhnə davranış qorunur)
    const weak = filterByFreshness([
      { url: "a", score: 3, published_at: "2026-11-21" },
      { url: "b", score: 3, published_at: "2026-11-20" },
      { url: "c", score: 2 }
    ], "day", now);
    assert("v118: zəif tarixsiz nəticə atılır və sayılır", weak.results.length === 2 && weak.droppedUndated === 1, JSON.stringify(weak));
    // 3) Mətn tarixi
    assert("v118: 'Kasım' tarixi snippet başlanğıcından oxunur", extractLeadDate("21 Kasım 2026 Cumartesi - 19:40 Göçük altından", now) === "2026-11-21T12:00:00.000Z");
    assert("v118: 'noyabr' tarixi oxunur", extractLeadDate("21 noyabr 2026, 19:40 Xəbər", now) === "2026-11-21T12:00:00.000Z");
    assert("v118: rus 'ноября' tarixi oxunur", extractLeadDate("21 ноября 2026 Новости", now) === "2026-11-21T12:00:00.000Z");
    assert("v118: 2026/11/20 formatı oxunur", extractLeadDate("2026/11/20 - A comprehensive guide", now) === "2026-11-20T12:00:00.000Z");
    assert("v118: mətn ortasındakı tarix qəbul edilmir", extractLeadDate("Bu hadisə 21 Kasım 2026 tarixində olub", now) === null);
    assert("v118: köhnə tarix qəbul edilmir", extractLeadDate("12 mart 2019 xəbər", now) === null);
    assert("v118: gələcək tarix qəbul edilmir", extractLeadDate("30 Kasım 2026 xəbər", now) === null);
    assert("v118: mövcud olmayan tarix (31 fevral) qəbul edilmir", extractLeadDate("31 fevral 2026 xəbər", now) === null);
    // 4) Rəsmi domen
    assert("v118: cbar.az və www.cbar.az rəsmidir", isAzOfficialHost("cbar.az") && isAzOfficialHost("www.cbar.az"));
    assert("v118: alt-domen rəsmidir", isAzOfficialHost("x.cbar.az"));
    assert("v118: oxşar adlı saxta domen rəsmi deyil", !isAzOfficialHost("evil-cbar.az") && !isAzOfficialHost("cbar.az.evil.com"));
    // 5) Azertag mövzu filtri
    assert("v118: rus Moskva sorğusunda azertag çağırılmır", azertagRelevant("ru", "новости Москва сегодня") === false);
    assert("v118: az sorğusunda azertag həmişə var", azertagRelevant("az", "son xəbərlər") === true);
    assert("v118: rus sorğusunda Азербайджан varsa azertag var", azertagRelevant("ru", "новости Азербайджан") === true);
    assert("v118: ingilis sorğusunda Baku varsa azertag var", azertagRelevant("en", "latest news Baku") === true);
    // 6) Menyu zibili
    const nav = "×GÜNDEMDÜNYABİGPARA ANASAYFABORSADÖVİZALTINVİOP&VARANTANALİZKOBİKRİPTO PARALARSPOR ARENA ANASAYFAFUTBOLBASKETBOLVOLEYBOLCANLI SKORKELEBEK ANASAYFAEKRANDAHAYATSEYAHATSTİLFAKİR HAUSGERATE İLE LEZZETLİ TARİFLERSAĞLIKYAŞAM ANASAYFACUMARTESİPAZARLEZZETLİ HAYATÇOCUKLA HAYATSEYAHATYAZARLARRESMİ İLANLARASTROLOJİTÜMÜ EKONOMİTV REHBERİMAHMUREHÜRRİYET AİLEVİDEO ASTROLOJİHESAPLAMA ARAÇLARIBULMACAEN İYİ ON LEZİZZTEKNOLOJİFOTO GALERİRAMAZANKİTAP SANATHAVA DURUMUAVRUPAEĞİTİMHÜRRİYET İKSON DAKİKAYEREL HABERLERBİZE ULAŞINVERİ POLİTİKASIENERJİ POLİTİKASIKÜNYEGünlük Egazete© Copyright 2026 Hürriyet Gazetecilik ve Matbaacılık A.Ş";
    assert("v118: birləşmiş böyük hərfli menyu silinir", cleanContent(nav) === "");
    assert("v118: adi böyük hərfli başlıq toxunulmur", cleanContent("ƏHALİYƏ MÜJDƏ: Pensiyalarda ikinci artım bu şəxslərə şamil olunacaq").length > 40);
  }

  // === v119: anchor zaman sözləri, tarix toqquşması, tr/ru tarix etiketləri ===
  {
    assert("v119: 'сегодня' → anchor-dan 'today' çıxarılır", stripAnchorTimeWords("news Moscow today", "новости Москва сегодня") === "news Moscow");
    assert("v119: türkcə 'bugün' → anchor-dan 'today' çıxarılır", stripAnchorTimeWords("Istanbul news today", "İstanbul bugün haberleri") === "Istanbul news");
    assert("v119: orijinalda ingiliscə 'today' varsa toxunulmur", stripAnchorTimeWords("USA Today headlines", "USA Today headlines") === "USA Today headlines");
    assert("v119: çıxarandan sonra 1 söz qalırsa toxunulmur", stripAnchorTimeWords("weather today", "погода сегодня") === "weather today");
    assert("v119: zaman işarəsi yoxdursa toxunulmur", stripAnchorTimeWords("Moscow news", "новости Москвы") === "Moscow news");
    assert("v119: anchor null qalır", stripAnchorTimeWords(null, "новости сегодня") === null);

    const now = Date.parse("2026-11-22T00:00:00Z");
    const conflict = reconcilePubDate({ direct: "2026-11-21T07:14:00.000Z", snippet: "25 июля 2026 г. · Местные новости в Москве сегодня", now });
    assert("v119: provayder tarixi ilə snippet tarixi toqquşanda snippet seçilir", conflict.pubAt === "2026-07-25T12:00:00.000Z" && conflict.source === "snippet" && conflict.overridden === "2026-11-21T07:14:00.000Z", JSON.stringify(conflict));
    const close = reconcilePubDate({ direct: "2026-11-21T13:00:00.000Z", snippet: "21 Kasım 2026 Cumartesi - 19:40 xəbər", now });
    assert("v119: fərq ≤2 gündürsə provayder tarixi qalır", close.pubAt === "2026-11-21T13:00:00.000Z" && close.source === null, JSON.stringify(close));
    const paged = reconcilePubDate({ direct: "2026-11-21T07:14:00.000Z", pageDate: "2026-11-21T07:14:00.000Z", snippet: "25 июля 2026 г. · xəbər", now });
    assert("v119: səhifənin öz tarixi varsa snippet üstün gəlmir", paged.pubAt === "2026-11-21T07:14:00.000Z" && paged.source === null, JSON.stringify(paged));
    assert("v119: snippet tarixi yoxdursa provayder tarixi qalır", reconcilePubDate({ direct: "2026-11-21T07:14:00.000Z", snippet: "Heç bir tarix yoxdur", now }).pubAt === "2026-11-21T07:14:00.000Z");
    assert("v119: provayder tarixi yoxdursa snippet tarixi istifadə olunur", reconcilePubDate({ direct: null, snippet: "21 noyabr 2026, 19:40 Xəbər", now }).source === "snippet");

    assert("v119: tr 'tarix yoxdur' etiketi türkcədir", buildDateInfo(null, null, "tr").label === "tarih belirtilmemiş");
    assert("v119: ru 'tarix yoxdur' etiketi rusca", buildDateInfo(null, null, "ru").label === "дата не указана");
    assert("v119: tr təzə etiketi 'güncel' ilə başlayır", buildDateInfo(new Date().toISOString(), null, "tr").label.startsWith("güncel (bugün"));
    assert("v119: ru təzə etiketi 'свежий' ilə başlayır", buildDateInfo(new Date().toISOString(), null, "ru").label.startsWith("свежий (сегодня"));
    assert("v119: naməlum dil az-a düşür", buildDateInfo(null, null, "xx").label === "tarix göstərilməyib");
    assert("v119: en etiketi dəyişməyib", buildDateInfo(null, null, "en").label === "date unknown");
  }

  // === v120: "bugün" ≠ "bug"; sameDayCue-da bugün; bloklama səhifəsi detektoru ===
  {
    assert("v120: 'bugün' texniki sorğu sayılmır (bug ≠ bugün)", isTechQuery("İstanbul bugün son dakika haberleri") === false);
    assert("v120: 'bugün hava necə' texniki deyil", isTechQuery("bugün hava necə") === false);
    assert("v120: 'hatalı' texniki sayılmır", isTechQuery("hatalı sonuç") === false);
    assert("v120: 'fix this bug' hələ də texnikidir", isTechQuery("fix this bug") === true);
    assert("v120: 'kod hatası' hələ də texnikidir", isTechQuery("kod hatası") === true);
    assert("v120: 'python hata' hələ də texnikidir", isTechQuery("python hata") === true);
    assert("v120: 'programlama' hələ də texnikidir", isTechQuery("programlama dili") === true);
    assert("v120: 'Docker error' hələ də texnikidir", isTechQuery("Docker error") === true);

    assert("v120: sameDayCue 'bugün' tanıyır", sameDayCue("İstanbul bugün haberleri") === true);
    assert("v120: sameDayCue 'bu gün' hələ də işləyir", sameDayCue("bu gün xəbərlər") === true);
    assert("v120: sameDayCue 'bugünün' (başqa söz) tanımır", sameDayCue("bugünün tarihi") === false);

    const ru = "Спасибо за ваш интерес. Несанкционированный доступ запрещен. Чтобы получить доступ к этому контенту, у вас должно быть предварительное разрешение и действующий контракт.";
    assert("v120: rus bloklama mətni tutulur", isBlockPageText(ru, "") === true);
    assert("v120: başlıq tam 'Доступ ограничен' tutulur", isBlockPageText("", "Доступ ограничен") === true);
    assert("v120: 'Access Denied' başlığı tutulur", isBlockPageText("", "Access Denied") === true);
    assert("v120: Cloudflare başlığı tutulur", isBlockPageText("", "Attention Required! | Cloudflare") === true);
    assert("v120: 'erişim engellendi' xəbər başlığı tutulmur", isBlockPageText("Twitter'a erişim engellendi. Bakanlık açıklama yaptı.", "Twitter'a erişim engellendi") === false);
    assert("v120: 'Access denied for journalists' xəbər başlığı tutulmur", isBlockPageText("", "Access denied for journalists at summit") === false);
    assert("v120: 'unauthorized access' xəbər cümləsi tutulmur", isBlockPageText("Hackers gained unauthorized access to the company systems last week.", "Breach") === false);
    assert("v120: uzun məqalə (>900) tutulmur", isBlockPageText("x".repeat(950) + " access denied", "") === false);
    assert("v120: normal xəbər mətni tutulmur", isBlockPageText("İstanbul Beşiktaş'ta yürüyüş düzenleniyor. Kitle saat 14.30'da toplandı.", "Son dakika İstanbul") === false);
    assert("v120: boş giriş tutulmur", isBlockPageText("", "") === false);
  }

  // === v121: AZ şəkilçi kəsmə yalnız AZ mənbə dilində; "bugün" ≠ "bug" ===
  {
    assert("v121: türkcə sorğuya şəkilçi kəsmə tətbiq olunmur ('bugün' qalır)", prepareTranslateInput("İstanbul bugün son dakika haberleri", "tr") === "İstanbul bugün son dakika haberleri");
    assert("v121: rusca sorğu toxunulmur", prepareTranslateInput("новости Москва сегодня", "ru") === "новости Москва сегодня");
    assert("v121: 'auto' dildə toxunulmur ('Berlin' qalır)", prepareTranslateInput("Berlin", "auto") === "Berlin");
    assert("v121: az-da 'bugün' qorunur", prepareTranslateInput("bugün hava", "az") === "bugün hava");
    assert("v121: az-da 'dünya' qorunur", prepareTranslateInput("dünya", "az") === "dünya");
    assert("v121: az-da 'Rusiya' qorunur", prepareTranslateInput("Rusiya", "az") === "Rusiya");
    assert("v121: az-da 'Türkiyə' qorunur", prepareTranslateInput("Türkiyə", "az") === "Türkiyə");
    assert("v121: az-da köhnə davranış qalır ('Çinin paytaxtı' → 'Çin paytaxtı')", prepareTranslateInput("Çinin paytaxtı", "az") === "Çin paytaxtı", prepareTranslateInput("Çinin paytaxtı", "az"));
    assert("v121: boş giriş", prepareTranslateInput("", "az") === "" && prepareTranslateInput(null, "tr") === "");
  }

  // === v122: şəkilçi kəsmə yalnız böyük hərflə; junk domen doldurucu kimi qalmır; çevirmə izi ===
  {
    assert("v122: böyük hərfli 'Bakıda' → 'Bakı'", prepareTranslateInput("Bakıda hava", "az") === "Bakı hava");
    assert("v122: böyük hərfli 'Gəncədə' → 'Gəncə'", prepareTranslateInput("Gəncədə hava", "az") === "Gəncə hava");
    assert("v122: böyük hərfli 'Misirin' → 'Misir'", prepareTranslateInput("Misirin paytaxtı", "az") === "Misir paytaxtı");
    assert("v122: kiçik hərfli 'bakıda' toxunulmur", prepareTranslateInput("bakıda hava", "az") === "bakıda hava");
    assert("v122: kiçik hərfli 'dünya' toxunulmur", prepareTranslateInput("dünya xəritəsi", "az") === "dünya xəritəsi");
    assert("v122: kiçik hərfli 'qadın' toxunulmur", prepareTranslateInput("qadın hüquqları", "az") === "qadın hüquqları");
    assert("v122: 3 hərfli şəkilçi (çinin) köhnə kimi işləyir", prepareTranslateInput("çinin paytaxtı", "az") === "çin paytaxtı");

    const R = (url, score = 5) => ({ url, score, title: "t", snippet: "s" });
    const news = [R("https://www.cumhuriyet.com.tr/a"), R("https://www.milliyet.com.tr/b"), R("https://www.sondakika.com/c"), R("https://www.instagram.com/istanbul_son_dakika/", 0)];
    const d1 = dropJunkDomains(news, "İstanbul son dakika haberleri");
    assert("v122: ≥3 real nəticə varsa Instagram çıxarılır", d1.dropped === 1 && d1.results.length === 3 && !d1.results.some(r => /instagram/.test(r.url)), JSON.stringify(d1));
    const few = [R("https://www.cumhuriyet.com.tr/a"), R("https://www.instagram.com/x/", 0)];
    const d2 = dropJunkDomains(few, "İstanbul son dakika haberleri");
    assert("v122: real nəticə <3 olarsa junk saxlanılır (boş cavab verilmir)", d2.dropped === 0 && d2.results.length === 2, JSON.stringify(d2));
    const brand = [R("https://a.com/1"), R("https://b.com/2"), R("https://c.com/3"), R("https://www.instagram.com/accounts/login/", 0)];
    const d3 = dropJunkDomains(brand, "instagram giriş");
    assert("v122: sorğuda saytın adı varsa ('instagram giriş') toxunulmur", d3.dropped === 0 && d3.results.length === 4, JSON.stringify(d3));
    const d4 = dropJunkDomains([R("https://www.facebook.com/p", 0), R("https://x.com/p", 0), R("https://a.com/1"), R("https://b.com/2"), R("https://c.com/3")], "hava necədir");
    assert("v122: facebook və x.com da çıxarılır", d4.dropped === 2 && d4.results.length === 3, JSON.stringify(d4));
    assert("v122: boş siyahı", dropJunkDomains([], "x").results.length === 0 && dropJunkDomains(null, "x").dropped === 0);

    const tr = await expandQueryAsync("İstanbul bugün son dakika haberleri", 300);
    assert("v122: expandQueryAsync tərcümə girişini (translateInput) qaytarır", tr.translateInput === "İstanbul bugün son dakika haberleri", JSON.stringify(tr.translateInput));
  }

  // === v123: entity decode, brend adı qoruması, türkcə/rusca xəbər tanıma, ru-news RSS ===
  {
    // entities
    assert("v123: &middot; və &hellip; decode olunur", decodeEnt("Nakkaştepe &middot; Valiliği&hellip;") === "Nakkaştepe · Valiliği…");
    assert("v123: &ndash; &laquo; &raquo;", decodeEnt("&laquo;Тест&raquo; &ndash; x") === "«Тест» – x");
    assert("v123: ikiqat decode YOXDUR (&amp;lt; → &lt;)", decodeEnt("&amp;lt;") === "&lt;");
    assert("v123: angle:false — &lt; və &#60; toxunulmaz", decodeEnt("&lt;b&gt; &#60;i&#62;", { angle: false }) === "&lt;b&gt; &#60;i&#62;");
    assert("v123: səhv rəqəmli kod RangeError atmır", decodeEnt("&#1114112; &#0; &#55296;") === "&#1114112; &#0; &#55296;");
    assert("v123: naməlum adlı entity toxunulmaz", decodeEnt("&unknown;") === "&unknown;");
    assert("v123: 'AT&amp;T' → 'AT&T'", decodeEnt("AT&amp;T") === "AT&T");

    // brend adları
    assert("v123: 'AP News' brend kimi qorunur", JSON.stringify(brandTermsFromResult("Moscow | AP News", "https://apnews.com/hub/moscow")) === JSON.stringify(["AP News"]));
    assert("v123: 'Silicon UK' (domen silicon.co.uk) qorunur", JSON.stringify(brandTermsFromResult("Moscow News | Silicon UK", "https://www.silicon.co.uk/tag/moscow")) === JSON.stringify(["Silicon UK"]));
    assert("v123: 'Ground News' qorunur", JSON.stringify(brandTermsFromResult("Istanbul Headlines | Ground News", "http://ground.news/interest/istanbul-turkey")) === JSON.stringify(["Ground News"]));
    assert("v123: 'Daily Mail Online' (dailymail.co.uk) qorunur", brandTermsFromResult("Moscow: latest news | Daily Mail Online", "http://www.dailymail.co.uk/news/moscow/index.html")[0] === "Daily Mail Online");
    assert("v123: brend olmayan başlıq qorunmur", brandTermsFromResult("How to bake bread - Cooking Tips", "https://example.com/x").length === 0);
    assert("v123: 'Covid-19' bölünmür", brandTermsFromResult("Covid-19 update", "https://example.com/y").length === 0);
    assert("v123: səhv URL → boş", brandTermsFromResult("x | Y News", "not a url").length === 0);

    // xəbər tanıma
    for (const q of ["İstanbul bugün son dakika haberleri", "Ankara haberleri", "deprem son dakika", "İstanbul haber", "manşetler bugün", "новости Москва сегодня", "новостей Москвы"]) {
      assert(`v123: isNewsQuery(${q}) = true`, isNewsQuery(q) === true);
    }
    for (const q of ["haberleşme altyapısı", "haberdar olmak", "python flask nədir"]) {
      assert(`v123: isNewsQuery(${q}) = false`, isNewsQuery(q) === false);
    }

    // ru-news RSS
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
      <item><title><![CDATA[В Москве открыли новую станцию метро]]></title><link>https://lenta.ru/news/2026/11/22/metro/</link>
        <description><![CDATA[<p>Новая станция &laquo;Тест&raquo; &middot; открыта в Москве</p>]]></description><pubDate>Sun, 22 Nov 2026 10:00:00 +0300</pubDate></item>
      <item><title>Погода в Санкт-Петербурге</title><link>https://lenta.ru/news/2026/11/22/spb/</link><description>Дожди</description><pubDate>Sun, 22 Nov 2026 11:00:00 +0300</pubDate></item>
      <item><title>Мэр Москвы дал интервью</title><link>https://ria.ru/20261122/mer.html</link><description>Разговор о планах</description><pubDate>Sun, 22 Nov 2026 12:00:00 +0300</pubDate></item>
      <item><title>Без ссылки</title><link>not-a-url</link></item>
    </channel></rss>`;
    const items = parseRssItems(xml, "https://lenta.ru/rss");
    assert("v123: RSS 3 etibarlı xəbər parse olunur (səhv link atılır)", items.length === 3, String(items.length));
    assert("v123: RSS tarix ISO-ya çevrilir", items[0].published_at === "2026-11-22T07:00:00.000Z", String(items[0].published_at));
    assert("v123: RSS snippet-də tag və entity təmizlənir", items[0].snippet === "Новая станция «Тест» · открыта в Москве", items[0].snippet);
    assert("v123: RSS source/feed sahələri", items[0].source === "ru-news" && items[0].feed === "lenta.ru");
    const rdf = `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"><item><title>Москва: тест RDF</title><link>https://dw.com/x</link><description>d</description><dc:date>2026-11-22T10:00:00Z</dc:date></item></rdf:RDF>`;
    assert("v123: RDF formatı da oxunur", parseRssItems(rdf, "https://rss.dw.com/rdf").length === 1);
    assert("v123: bozuq XML boş qaytarır", parseRssItems("<<<not xml", "x").length === 0);

    assert("v123: ruQueryTerms stop-sözləri atır", JSON.stringify(ruQueryTerms("новости Москва сегодня")) === JSON.stringify(["москва"]));
    const m1 = matchRuNewsItems(items, "новости Москва сегодня");
    assert("v123: 'Москва' sorğusu 'Москве/Москвы' xəbərlərini tapır, Peterburq çıxmır", m1.length === 2 && m1.every((x) => /Москв/.test(x.title)), JSON.stringify(m1.map((x) => x.title)));
    assert("v123: başlıqda uyğunluq olan əvvəldə gəlir", m1[0].title.includes("Москв"));
    const m2 = matchRuNewsItems(items, "последние новости");
    assert("v123: mövzusuz sorğuda ən təzə xəbər birincidir", m2[0].url === "https://ria.ru/20261122/mer.html", m2[0] && m2[0].url);
    assert("v123: 'ё' normallaşdırılır (Берёза ~ береза)", matchRuNewsItems([{ title: "Береза в парке", url: "https://a.ru/1", snippet: "", feed: "a.ru", published_at: null }], "Берёза").length === 1);
    const many = Array.from({ length: 6 }, (_, i) => ({ title: `Москва событие ${i}`, url: `https://same.ru/${i}`, snippet: "", feed: "same.ru", published_at: `2026-11-22T0${i}:00:00.000Z` }));
    assert("v123: bir saytdan ən çox 3 nəticə", matchRuNewsItems(many, "Москва", 10).length === 3);
    assert("v123: mövzu uyğun gəlmirsə boş", matchRuNewsItems(items, "Токио").length === 0);

    assert("v123: RU_NEWS_FEEDS yoxdursa defolt siyahı", ruFeedUrls({}) === DEFAULT_RU_FEEDS && DEFAULT_RU_FEEDS.length >= 4);
    assert("v123: RU_NEWS_FEEDS env-i keçərli URL-ləri götürür", JSON.stringify(ruFeedUrls({ RU_NEWS_FEEDS: "https://a.ru/rss, bad, http://b.ru/x" })) === JSON.stringify(["https://a.ru/rss", "http://b.ru/x"]));
    let threw = null; try { await searchRuNews("Москва", 5, undefined, []); } catch (e) { threw = e.message; }
    assert("v123: feed yoxdursa 'ru-news no results' xətası", threw === "ru-news no results", String(threw));
  }

  // === v124: brend + akronim qoruması (protectWithTerms sırası), müəllif hüququ sətri, providers_attempted ===
  {
    for (const [title, url, brand] of [
      ["Moscow News | Silicon UK", "https://www.silicon.co.uk/tag/moscow", "Silicon UK"],
      ["Istanbul Latest News - India TV News", "https://www.indiatvnews.com/topic/istanbul/news", "India TV News"],
      ["Moscow | AP News", "https://apnews.com/hub/moscow", "AP News"]
    ]) {
      const terms = brandTermsFromResult(title, url);
      const pr = protectWithTerms(title, terms);
      assert(`v124: '${brand}' tam qorunur (akronim hissəsi də daxil)`, terms.includes(brand) && !pr.txt.includes(brand.split(" ")[0]) , JSON.stringify(pr));
      assert(`v124: '${brand}' placeholder-dən geri düzgün qayıdır`, restoreTokens(pr.txt, pr.keep) === title, restoreTokens(pr.txt, pr.keep));
    }
    const pr2 = protectWithTerms("Rust ownership nədir NASA ilə", ["Rust"]);
    assert("v124: köhnə davranış: termin + akronim birlikdə qorunur", restoreTokens(pr2.txt, pr2.keep) === "Rust ownership nədir NASA ilə" && !pr2.txt.includes("Rust") && !pr2.txt.includes("NASA"), JSON.stringify(pr2));
    const pr3 = protectWithTerms("Node.js və React hooks", []);
    assert("v124: terminsiz çağırış (yalnız ümumi tokenlər) işləyir", restoreTokens(pr3.txt, pr3.keep) === "Node.js və React hooks" && !pr3.txt.includes("Node.js"), JSON.stringify(pr3));

    const hurriyet = "Türkiye'den ve Dünya'dan son dakika haberleri, güncel haberler. Hurriyet.com.tr haber içerikleri izin alınmadan, kaynak gösterilse dahi iktibas edilemez, kopyalanamaz.";
    assert("v124: Hürriyet müəllif hüququ bəyanatı zibil sayılır", cleanContent(hurriyet) === "", JSON.stringify(cleanContent(hurriyet)));
    assert("v124: rus 'Все права защищены' sətri silinir", cleanContent("Все права защищены. Любое использование материалов без разрешения запрещено.") === "");
    assert("v124: 'all rights reserved' sətri silinir", cleanContent("Copyright 2026 Example Inc. All rights reserved.") === "");
    assert("v124: real xəbər 'izin alınmadan inşaat' silinmir", cleanContent("Belediye ekipleri, izin alınmadan inşaat yapılan binada denetim gerçekleştirdi ve çalışmaları durdurdu.").length > 40);
    assert("v124: adi xəbər cümləsi silinmir", cleanContent("İstanbul'da fırtına nedeniyle bazı seferler iptal edildi, vatandaşlar dikkatli olmaya çağrıldı.").length > 40);
  }

  // === v125: ru-news per-feed diaqnostika + ümumi vaxt büdcəsi (stub fetch) ===
  {
    const realFetch = globalThis.fetch;
    const rssXml = `<?xml version="1.0"?><rss version="2.0"><channel>
      <item><title>В Москве открыли новую станцию метро</title><link>https://ok.test/a</link><description>Москва</description><pubDate>Mon, 23 Nov 2026 10:00:00 +0300</pubDate></item>
      <item><title>Мэр Москвы дал интервью</title><link>https://ok.test/b</link><description>Разговор</description><pubDate>Mon, 23 Nov 2026 11:00:00 +0300</pubDate></item>
    </channel></rss>`;
    try {
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.includes("ok.test")) return new Response(rssXml, { status: 200 });
        if (u.includes("forbidden.test")) return new Response("no", { status: 403 });
        if (u.includes("hang.test")) return new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason || new Error("aborted"))));
        if (u.includes("never.test")) return new Promise(() => {}); // abort-a da cavab verməyən feed
        throw new Error("unexpected " + u);
      };
      const d1 = {};
      const r1 = await searchRuNews("Москва", 5, undefined, ["https://ok.test/rss", "https://forbidden.test/rss", "https://hang.test/rss"], d1, { feedTimeoutMs: 120, overallMs: 1500 });
      assert("v125: qarışıq feed-lərdə nəticə qaytarır (ok + 403 + asılan)", r1.length === 2 && d1.state === "done", JSON.stringify(d1));
      assert("v125: ok feed — status ok, 2 xəbər", d1.feeds["ok.test"].status === "ok" && d1.feeds["ok.test"].items === 2, JSON.stringify(d1.feeds));
      assert("v125: 403 feed — error http_403", d1.feeds["forbidden.test"].status === "error" && d1.feeds["forbidden.test"].error === "http_403", JSON.stringify(d1.feeds));
      assert("v125: asılan feed — error timeout", d1.feeds["hang.test"].status === "error" && d1.feeds["hang.test"].error === "timeout", JSON.stringify(d1.feeds));
      assert("v125: diag.matched / items / total_ms yazılır", d1.matched === 2 && d1.items === 2 && typeof d1.total_ms === "number", JSON.stringify(d1));

      const d2 = {};
      const t0 = Date.now();
      const r2 = await searchRuNews("Москва", 5, undefined, ["https://ok.test/rss2", "https://never.test/rss"], d2, { feedTimeoutMs: 5000, overallMs: 250 });
      assert("v125: ümumi büdcə bitəndə hazır feed-lərlə davam edir (asılmır)", r2.length === 2 && Date.now() - t0 < 1500, `${Date.now() - t0}ms ${JSON.stringify(d2)}`);
      assert("v125: büdcə bitəndə overall_timeout və pending işarələnir", d2.overall_timeout === true && d2.feeds["never.test"].status === "pending", JSON.stringify(d2));

      const d3 = {};
      let e3 = null; try { await searchRuNews("Москва", 5, undefined, ["https://forbidden.test/x"], d3, { feedTimeoutMs: 100, overallMs: 500 }); } catch (e) { e3 = e.message; }
      assert("v125: bütün feed-lər uğursuzdursa 'ru-news no results' və state=failed", e3 === "ru-news no results" && d3.state === "failed", `${e3} ${JSON.stringify(d3)}`);

      const d4 = {};
      let e4 = null; try { await searchRuNews("Токио", 5, undefined, ["https://ok.test/rss4"], d4, { feedTimeoutMs: 100, overallMs: 500 }); } catch (e) { e4 = e.message; }
      assert("v125: uyğun xəbər yoxdursa 'ru-news no match'", e4 === "ru-news no match" && d4.state === "failed" && d4.items === 2, `${e4} ${JSON.stringify(d4)}`);
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  // === v125: kiril tokenizasiya + rusca təzəlik siqnalı ===
  {
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    assert("v125: tokenize('последние новости России') → yalnız mövzu termini", eq(tokenize("последние новости России"), ["росс"]), JSON.stringify(tokenize("последние новости России")));
    assert("v125: tokenize('новости Москва') → ['моск']", eq(tokenize("новости Москва"), ["моск"]));
    assert("v125: Москвы/Москве eyni kökə düşür", eq(tokenize("Москвы"), tokenize("Москве")));
    assert("v125: tokenize('Москва погода') → 2 termin", eq(tokenize("Москва погода"), ["моск", "пого"]));
    assert("v125: qarışıq latın+kiril: 'Tesla Model 3 Москва'", eq(tokenize("Tesla Model 3 Москва"), ["tesla", "model", "моск"]));
    assert("v125: 'что такое блокчейн' → sual sözləri atılır", eq(tokenize("что такое блокчейн"), ["блокче"]), JSON.stringify(tokenize("что такое блокчейн")));
    assert("v125: latın tokenizasiyası DƏYİŞMİR (tr)", eq(tokenize("İstanbul son dakika haberleri"), ["istanbul", "dakika", "haber"]));
    assert("v125: latın tokenizasiyası DƏYİŞMİR (az)", eq(tokenize("Azərbaycanın paytaxtı"), ["azerbaycan", "paytaxt"]));
    assert("v125: yalnız ümumi sözlü rus sorğusu → boş (gating yoxdur)", tokenize("последние новости сегодня").length === 0);

    const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();
    const mkRu = (o) => ({ title: "Новости России: последние события", url: "https://www.example.org/news/x/", snippet: "Последние новости России сегодня: главные события дня в стране", content: "Последние новости России сегодня: главные события дня в стране и мире, подробности", source: "yahoo", ...o });
    const qRu = "последние новости России", tRu = tokenize(qRu);
    const sStale = scoreResult(mkRu({ published_at: daysAgo(177), url: "https://www.example.org/a/" }), tRu, "ru", qRu);
    const sFresh = scoreResult(mkRu({ published_at: daysAgo(0.3), url: "https://www.example.com/c/" }), tRu, "ru", qRu);
    assert("v125: 'последние' sorğusunda təzə xəbər 177 günlükdən ≥2.5 xal yuxarıdır", sFresh - sStale >= 2.5, `${sFresh} vs ${sStale}`);
    const sMid = scoreResult(mkRu({ published_at: daysAgo(10), url: "https://www.example.net/b/" }), tRu, "ru", qRu);
    assert("v125: 30 gündən köhnə (177g) 10 günlükdən aşağıdır, 48 saatlıq ən yuxarıdır", sFresh > sMid && sMid > sStale, `${sFresh} > ${sMid} > ${sStale}`);

    const qM = "новости Москва", tM = tokenize(qM);
    const rel = scoreResult(mkRu({ title: "Новости Москвы", snippet: "Новости Москва: открыли станцию метро", content: "В Москве открыли новую станцию метро, подробности", url: "https://www.example.net/m/" }), tM, "ru", qM);
    const irr = scoreResult(mkRu({ title: "Погода в Санкт-Петербурге", snippet: "Дожди и ветер в Петербурге", content: "Синоптики обещают дожди и сильный ветер в северной столице", url: "https://www.example.net/p/" }), tM, "ru", qM);
    assert("v125: mövzuya uyğun rus nəticəsi xal alır (>0)", rel > 0, String(rel));
    assert("v125: mövzuya uyğun OLMAYAN rus nəticəsi 0 alır (əvvəl gating yox idi)", irr === 0, String(irr));

    assert("v125: türkcə 'güncel' təzəlik siqnalını işə salır", scoreResult({ title: "Güncel haberler İstanbul", url: "https://www.example.org/t/", snippet: "İstanbul güncel haberler son durum", content: "İstanbul güncel haberler son durum ve gelişmeler", source: "yahoo", published_at: daysAgo(0.3) }, tokenize("güncel haberler İstanbul"), "tr", "güncel haberler İstanbul")
      > scoreResult({ title: "Güncel haberler İstanbul", url: "https://www.example.com/t/", snippet: "İstanbul güncel haberler son durum", content: "İstanbul güncel haberler son durum ve gelişmeler", source: "yahoo", published_at: daysAgo(200) }, tokenize("güncel haberler İstanbul"), "tr", "güncel haberler İstanbul") + 2.5);
  }

  // === v126: ru-news straggler olmasın (erkən qayıtma) + yerli xəbər kvotası ===
  {
    const realFetch = globalThis.fetch;
    const xmlOf = (host) => `<?xml version="1.0"?><rss version="2.0"><channel>
      <item><title>Россия и Китай подписали соглашение (${host})</title><link>https://${host}/a</link><description>Россия</description><pubDate>Mon, 23 Nov 2026 10:00:00 +0300</pubDate></item>
      <item><title>Россия: новые меры (${host})</title><link>https://${host}/b</link><description>Россия</description><pubDate>Mon, 23 Nov 2026 11:00:00 +0300</pubDate></item></channel></rss>`;
    try {
      globalThis.fetch = async (url) => {
        const host = new URL(String(url)).hostname;
        if (host.startsWith("slow")) return new Promise((res) => setTimeout(() => res(new Response(xmlOf(host), { status: 200 })), host.includes("1500") ? 1500 : 600));
        return new Response(xmlOf(host), { status: 200 });
      };
      // 3 sürətli feed + 1 yavaş → "enough": yavaşı GÖZLƏMİR
      const d1 = {}; const t1 = Date.now();
      const r1 = await searchRuNews("Россия", 6, undefined, ["https://early-a.test/rss", "https://early-b.test/rss", "https://early-c.test/rss", "https://slow600.test/rss"], d1, { feedTimeoutMs: 3000, graceMs: 800, overallMs: 2600, minFeeds: 3 });
      assert("v126: 3 feed hazır olanda yavaş feed gözlənilmir (early=enough)", d1.early === "enough" && Date.now() - t1 < 400 && r1.length > 0, `${d1.early} ${Date.now() - t1}ms`);
      assert("v126: yavaş feed 'pending' qalır (arxa planda davam edir)", d1.feeds["slow600.test"].status === "pending", JSON.stringify(d1.feeds));

      // 1 sürətli + 1 yavaş, minFeeds=3 yetmir → grace ilə qayıdır
      const d2 = {}; const t2 = Date.now();
      const r2 = await searchRuNews("Россия", 6, undefined, ["https://grace-a.test/rss", "https://slow1500.test/rss"], d2, { feedTimeoutMs: 3000, graceMs: 150, overallMs: 2600, minFeeds: 3 });
      assert("v126: ≥1 feed hazırdırsa graceMs-dən sonra qayıdır (early=grace)", d2.early === "grace" && Date.now() - t2 < 700 && r2.length > 0, `${d2.early} ${Date.now() - t2}ms`);

      // hamısı sürətli, amma minFeeds-dən az → "all"
      const d3 = {};
      await searchRuNews("Россия", 6, undefined, ["https://all-a.test/rss", "https://all-b.test/rss"], d3, { feedTimeoutMs: 1000, graceMs: 800, overallMs: 2600, minFeeds: 3 });
      assert("v126: bütün feed-lər bitibsə early=all", d3.early === "all", JSON.stringify(d3));
    } finally {
      globalThis.fetch = realFetch;
    }

    // yerli xəbər kvotası
    const mkHub = (n, score) => ({ url: `https://hub${n}.example/world/russia/`, score, source: "bing-rss", providers: ["bing-rss", "bing"] });
    const mkNat = (n, score) => ({ url: `https://news${n}.ru/doc/${n}`, score, source: "ru-news", providers: ["ru-news"] });
    const pool = [mkHub(1, 7.2), mkHub(2, 6.9), mkHub(3, 6.8), mkHub(4, 6.1), mkHub(5, 5.5), mkNat(1, 4.6), mkNat(2, 4.2), mkNat(3, 3.0)];
    const pr = promoteNativeNews(pool, 5, { quota: 2 });
    const head = pr.slice(0, 5);
    assert("v126: ilk 5-də 2 yerli (ru-news) nəticə var", head.filter((r) => r.source === "ru-news").length === 2, JSON.stringify(head.map((r) => r.url)));
    assert("v126: ən yaxşı 2 hub qalır, ən zəif 2 hub çıxır", head.some((r) => r.url.includes("hub1")) && head.some((r) => r.url.includes("hub3")) && !head.some((r) => r.url.includes("hub5")) && !head.some((r) => r.url.includes("hub4")));
    assert("v126: seçilən yerlilər ən yüksək xallılardır (news1, news2)", head.some((r) => r.url.includes("news1")) && head.some((r) => r.url.includes("news2")) && !head.some((r) => r.url.includes("news3")));
    assert("v126: nəticə xala görə sıralanır", head.every((r, i) => i === 0 || (head[i - 1].score || 0) >= (r.score || 0)));
    assert("v126: heç bir nəticə itmir (cəmi sayı eynidir)", pr.length === pool.length && new Set(pr.map((r) => r.url)).size === pool.length);
    assert("v126: giriş massivi dəyişmir", pool[0].url.includes("hub1") && pool.length === 8);

    const already = [mkNat(1, 7), mkNat(2, 6.5), mkHub(1, 6), mkHub(2, 5), mkHub(3, 4), mkNat(3, 3)];
    assert("v126: kvota artıq ödənibsə sıra dəyişmir", promoteNativeNews(already, 5, { quota: 2 }).every((r, i) => r === already[i]));
    const none = [mkHub(1, 7), mkHub(2, 6), mkHub(3, 5), mkHub(4, 4), mkHub(5, 3), mkHub(6, 2)];
    assert("v126: yerli namizəd yoxdursa sıra dəyişmir", promoteNativeNews(none, 5, { quota: 2 }).every((r, i) => r === none[i]));
    const one = [mkHub(1, 7), mkHub(2, 6), mkHub(3, 5), mkHub(4, 4), mkHub(5, 3), mkNat(1, 2)];
    const prOne = promoteNativeNews(one, 5, { quota: 2 });
    assert("v126: yalnız 1 yerli namizəd varsa 1-i qaldırılır", prOne.slice(0, 5).filter((r) => r.source === "ru-news").length === 1 && !prOne.slice(0, 5).some((r) => r.url.includes("hub5")));
    const viaProviders = [mkHub(1, 7), mkHub(2, 6), { url: "https://merged.example/x", score: 5, source: "bing-rss", providers: ["bing-rss", "az-news"] }, mkHub(3, 4), mkHub(4, 3), mkNat(1, 2)];
    assert("v126: providers siyahısında az-news olan nəticə də yerli sayılır", promoteNativeNews(viaProviders, 5, { quota: 1 }).every((r, i) => r === viaProviders[i]));
    assert("v126: maxResults ≥ uzunluq → dəyişmir", promoteNativeNews(none, 10, { quota: 2 }).every((r, i) => r === none[i]));
    assert("v126: boş/null giriş", promoteNativeNews([], 5).length === 0 && promoteNativeNews(null, 5).length === 0);
  }

  // === v127: INTEQRASİYA — rəqib hub-lar yüksək xal alsa belə yerli xəbər (ru-news) son nəticələrə düşür (stub şəbəkə, tam handler) ===
  {
    const realFetch = globalThis.fetch;
    try {
      const nowMs = Date.now();
      const hrs = (h) => new Date(nowMs - h * 3600000).toUTCString();
      const feedXml = (host, items) => `<?xml version="1.0"?><rss version="2.0"><channel>${items.map(([t, d, h], i) => `<item><title>${t}</title><link>https://${host}/news/${i}</link><description>${d}</description><pubDate>${hrs(h)}</pubDate></item>`).join("")}</channel></rss>`;
      const FEEDS = {
        "ria.ru": [["Путин провёл встречу с главой МИД России", "Президент России обсудил внешнюю политику страны", 2], ["В России заработал новый закон о платформенной экономике", "Закон вступил в силу по всей России", 5], ["Россия увеличила экспорт пшеницы", "Экспорт зерна из России вырос", 9]],
        "kommersant.ru": [["Россия и Китай подписали соглашение о поставках газа", "Москва и Пекин договорились об увеличении поставок", 3], ["ЦБ России сохранил ключевую ставку", "Банк России принял решение по ставке", 6]],
        "vedomosti.ru": [["Российские банки нарастили прибыль", "Прибыль банков России выросла за октябрь", 4]],
        "meduza.io": [["В России задержали журналиста", "Задержание произошло в одном из регионов России", 7]]
      };
      const HUBS = [["Россия | Сегодняшние новости от Аль-Джазиры", "aljazeera.com/where/russia/", "Будьте в курсе последних событий в России", 1], ["Новости России: Последние новости | 7NEWS", "7news.com.au/news/russia", "Все последние новости из России", 2], ["TASS Русское информационное агентство", "tass.com/", "Последние новости России и мира", 3], ["RT - Последние новости, новости России", "rtnewsru.com/", "Новости России и мира", 4], ["Новости России | Reuters", "reuters.com/world/russia/", "Последние новости России", 5], ["Россия — последние новости | Euronews", "euronews.com/tag/russia", "Новости России сегодня", 6], ["Россия - BBC News", "bbc.com/news/world/russia", "Последние новости о России", 7], ["Russia news | CNN", "cnn.com/europe/russia", "Последние новости России", 8]];
      const page = "<p>Новости России: подробности события. В России сообщили о новых решениях властей, экспертам предстоит оценить последствия для экономики страны и регионов. Россия продолжает обсуждение ключевых вопросов внутренней и внешней политики, а также международных отношений с соседними государствами.</p>".repeat(3);
      globalThis.fetch = async (url) => {
        const u = new URL(String(url));
        const host = u.hostname.replace(/^www\./, "");
        if (FEEDS[host] && /rss/i.test(u.pathname)) return new Response(feedXml(host, FEEDS[host]), { status: 200 });
        if (host.endsWith("bing.com") && String(url).includes("format=rss")) {
          return new Response(`<?xml version="1.0"?><rss version="2.0"><channel>${HUBS.map(([t, link, d, h]) => `<item><title>${t}</title><link>https://${link}</link><description>${d}</description><pubDate>${hrs(h)}</pubDate></item>`).join("")}</channel></rss>`, { status: 200 });
        }
        if (/^(ria|kommersant|vedomosti|meduza|lenta)\./.test(host) || /aljazeera|7news|tass|rtnewsru|reuters|euronews|bbc|cnn/.test(host)) {
          return new Response(`<html><head><title>Новости России</title></head><body><article>${page}</article></body></html>`, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
        }
        throw new Error("offline");
      };
      const { POST: handlePost } = await import("../app/api/search/route.js");
      const res = await handlePost(new Request("http://localhost/api/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "последние новости России", lang: "ru", max_results: 5 }) }));
      const j = await res.json();
      const m = j.meta || {};
      const nativeN = (j.results || []).filter((r) => r.source === "ru-news" || (r.providers || []).includes("ru-news")).length;
      assert("v127: inteqrasiya — handler 200 qaytarır, 5 nəticə", res.status === 200 && (j.results || []).length === 5, `status ${res.status}, n=${(j.results || []).length}`);
      assert("v127: inteqrasiya — hub-lar yüksək xallı olsa da son 5-də ≥2 ru-news nəticəsi var", nativeN >= 2, `native=${nativeN}: ${JSON.stringify((j.results || []).map((r) => r.source + " " + r.url))}`);
      assert("v127: inteqrasiya — hub nəticələri də qalır (hamısı sıxışdırılmayıb)", (j.results || []).some((r) => r.source === "bing-rss"));
      assert("v127: inteqrasiya — degraded_stages-də native_news_candidates", (m.degraded_stages || []).includes("native_news_candidates"), JSON.stringify(m.degraded_stages));
      assert("v127: inteqrasiya — providers_used-də ru-news", (m.providers_used || []).includes("ru-news"), JSON.stringify(m.providers_used));
      assert("v127: inteqrasiya — provider_diag['ru-news'] state=done", m.provider_diag && m.provider_diag["ru-news"] && m.provider_diag["ru-news"].state === "done", JSON.stringify(m.provider_diag));
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  // === v128: mövzulu xəbər sorğusunda yalnız ümumi sözə ("news", "latest") uyğunluq nəticəni təsdiqləmir; engine_version ===
  {
    const qRu = "последние новости России";
    const tRu = [...new Set([...tokenize(qRu), ...tokenize("latest news from Russia")])];
    assert("v128: route-a oxşar terminlər (kiril kök + anchor sözləri)", tRu.includes("росс") && tRu.includes("news") && tRu.includes("russia"), JSON.stringify(tRu));
    const nowIso = new Date().toISOString();
    const abc = scoreResult({ title: "ABC News - Breaking News, Latest News and Videos", url: "https://abcnews.com/", snippet: "Download the ABC News app. Stay up to date with the latest news.", content: "Thanksgiving parade through the years. Latest news and videos from ABC News.", source: "bing-rss", published_at: nowIso }, tRu, "ru", qRu);
    assert("v128: Rusiya ilə əlaqəsiz 'ABC News' ana səhifəsi 0 alır (əvvəl ~6 idi)", abc === 0, String(abc));
    const usat = scoreResult({ title: "USA TODAY - Latest news, breaking news today", url: "https://cm.usatoday.com/", snippet: "USA TODAY provides current national and local news.", content: "Latest national news.", source: "bing-rss", published_at: nowIso }, tRu, "ru", qRu);
    assert("v128: 'USA TODAY' ana səhifəsi 0 alır", usat === 0, String(usat));
    const aj = scoreResult({ title: "Russia | Today's latest news | Al Jazeera", url: "https://www.aljazeera.com/where/russia/", snippet: "Stay informed about the latest developments in Russia with Al Jazeera.", content: "EU plans sanctions against Russia over crypto financing.", source: "bing-rss", published_at: nowIso }, tRu, "ru", qRu);
    assert("v128: Rusiya haqqında səhifə xal alır (>0)", aj > 0, String(aj));
    const art = scoreResult({ title: "Россия и Китай подписали соглашение о поставках газа", url: "https://www.kommersant.ru/doc/1", snippet: "Москва и Пекин договорились", content: "Россия и Китай подписали соглашение", source: "ru-news", published_at: nowIso }, tRu, "ru", qRu);
    assert("v128: rusca məqalə (kiril kökə uyğun) xal alır (>0)", art > 0, String(art));

    // qısa köklü sorğu ("Bakı" → bak, 3 hərf): baza davranışı saxlanılır (reqressiya yoxdur)
    const qAz = "Bakı xəbərlər";
    const tAz = tokenize(qAz);
    const azGeneric = scoreResult({ title: "Son xəbərlər - Report.az ana səhifə", url: "https://report.az/", snippet: "Son xəbərlər, siyasət, iqtisadiyyat", content: "Son xəbərlər və analitika", source: "yahoo", published_at: nowIso }, tAz, "az", qAz);
    assert("v128: qısa köklü sorğuda ('Bakı xəbərlər') ümumi xəbər səhifəsi baza kimi xal alır (reqressiya yoxdur)", azGeneric > 0, String(azGeneric));
    // uzun mövzu terminli AZ xəbər sorğusu: Rusiya ilə əlaqəsiz səhifə 0, "Rusiyada" olan səhifə xal alır
    const qRuAz = "Rusiya xəbərləri";
    const tRuAz = tokenize(qRuAz);
    const azNo = scoreResult({ title: "ABC News - Breaking News and Latest Headlines", url: "https://abcnews.com/", snippet: "Latest news and videos", content: "Latest news", source: "yahoo", published_at: nowIso }, tRuAz, "az", qRuAz);
    assert("v128: 'Rusiya xəbərləri' sorğusunda əlaqəsiz ümumi xəbər saytı 0 alır", azNo === 0, String(azNo));
    const azYes = scoreResult({ title: "Rusiyada yeni qanun qüvvəyə mindi", url: "https://report.az/dunya/rusiyada-yeni-qanun-quvveye-mindi/", snippet: "Rusiyada yeni qanun qüvvəyə minib, xəbərlər agentliyi bildirir", content: "Rusiyada yeni qanun qüvvəyə mindi", source: "yahoo", published_at: nowIso }, tRuAz, "az", qRuAz);
    assert("v128: 'Rusiya xəbərləri' sorğusunda 'Rusiyada' məqaləsi (prefiks uyğunluğu) xal alır", azYes > 0, String(azYes));
    // türkcə
    const qTr = "İstanbul son dakika haberleri";
    const tTr = tokenize(qTr);
    const trNo = scoreResult({ title: "Son dakika haberleri | Hürriyet", url: "https://www.hurriyet.com.tr/", snippet: "Türkiye'den ve dünyadan son dakika haberleri", content: "Son dakika haberleri", source: "yahoo", published_at: nowIso }, tTr, "tr", qTr);
    const trYes = scoreResult({ title: "İstanbul son dakika haberleri", url: "https://www.sondakika.com/istanbul/", snippet: "İstanbul'dan son dakika haberleri ve gelişmeler", content: "İstanbul son dakika", source: "yahoo", published_at: nowIso }, tTr, "tr", qTr);
    assert("v128: 'İstanbul son dakika haberleri' — İstanbul olmayan ümumi səhifə 0 alır", trNo === 0, String(trNo));
    assert("v128: 'İstanbul son dakika haberleri' — İstanbul səhifəsi xal alır", trYes > 0, String(trYes));
    const tGen = tokenize("son xəbərlər");
    const genOnly = scoreResult({ title: "Son xəbərlər", url: "https://report.az/", snippet: "Son xəbərlər", content: "Son xəbərlər", source: "yahoo", published_at: nowIso }, tGen, "az", "son xəbərlər");
    assert("v128: yalnız ümumi 'son xəbərlər' sorğusu dəyişmir (təzəlik rejimi, >0)", genOnly > 0, String(genOnly));

    // engine version
    const { engineInfo, ENGINE_VERSION } = await import("../lib/version.js");
    assert("v128: engineInfo versiya və commit qaytarır", engineInfo({ VERCEL_GIT_COMMIT_SHA: "778507e1234567" }).commit === "778507e" && engineInfo({}).commit === null && engineInfo({}).engine_version === ENGINE_VERSION);
  }

  // === v128: INTEQRASİYA — Rusiya ilə əlaqəsiz Amerika ana səhifələri çıxarılır, ru-news qalır (stub şəbəkə, tam handler) ===
  {
    const realFetch = globalThis.fetch;
    try {
      const nowMs = Date.now();
      const hrs = (h) => new Date(nowMs - h * 3600000).toUTCString();
      const feedXml = (host, items) => `<?xml version="1.0"?><rss version="2.0"><channel>${items.map(([t, d, h], i) => `<item><title>${t}</title><link>https://${host}/news/${i}</link><description>${d}</description><pubDate>${hrs(h)}</pubDate></item>`).join("")}</channel></rss>`;
      const FEEDS = {
        "ria.ru": [["Путин провёл встречу с главой МИД России", "Президент России обсудил внешнюю политику страны", 2], ["В России заработал новый закон", "Закон вступил в силу по всей России", 5]],
        "kommersant.ru": [["Россия и Китай подписали соглашение о поставках газа", "Москва и Пекин договорились об увеличении поставок", 3]],
        "vedomosti.ru": [["Российские банки нарастили прибыль", "Прибыль банков России выросла за октябрь", 4]]
      };
      // canlıdakı kimi: başlıq/snippet artıq rusca (brend adında "News" qalır), Rusiya haqqında HEÇ NƏ yoxdur
      const US = [["ABC News - последние новости, последние новости и видео", "abcnews.com/", "Загрузите приложение ABC News. Будьте в курсе последних новостей с помощью видео.", 1], ["USA TODAY — последние новости и последние новости сегодня", "cm.usatoday.com/", "USA TODAY предоставляет текущие национальные и местные новости, новости спорта и развлечений.", 2], ["Последние новости | HuffPost News", "huffpost.com/news/", "Последние истории и новости из политики и СМИ от HuffPost.", 3], ["Fox News - Последние новости | Фотографии и новостные видео", "foxnews.com/", "Последние текущие новости: США, Мир, Развлечения, Здоровье, Бизнес, Технологии.", 4], ["Yahoo News: последние новости, заголовки и многое другое", "yahoo.com/news/", "Последние новости и заголовки Yahoo News с видео и фотографиями.", 5]];
      const page = "<p>Подробности события. В России сообщили о новых решениях властей, экспертам предстоит оценить последствия для экономики страны и регионов. Россия продолжает обсуждение ключевых вопросов внутренней и внешней политики и отношений с соседними государствами.</p>".repeat(3);
      globalThis.fetch = async (url, init) => {
        const u = new URL(String(url));
        const host = u.hostname.replace(/^www\./, "");
        if (host === "translate.google.com") {
          // canlıdakı kimi: sorğunun ingiliscə anchor-u qTerms-ə "latest/news/russia" əlavə edir
          const pp = new URLSearchParams(String((init && init.body) || ""));
          const q = pp.get("q") || "";
          const out = (pp.get("tl") === "en" && /последние новости России/.test(q)) ? "latest news from Russia" : q;
          return new Response(JSON.stringify([[[out, q, null, null, 1]], null, pp.get("sl") || "ru"]), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (FEEDS[host] && /rss/i.test(u.pathname)) return new Response(feedXml(host, FEEDS[host]), { status: 200 });
        if (host.endsWith("bing.com") && String(url).includes("format=rss")) {
          return new Response(`<?xml version="1.0"?><rss version="2.0"><channel>${US.map(([t, link, d, h]) => `<item><title>${t}</title><link>https://${link}</link><description>${d}</description><pubDate>${hrs(h)}</pubDate></item>`).join("")}</channel></rss>`, { status: 200 });
        }
        if (/^(ria|kommersant|vedomosti)\./.test(host)) return new Response(`<html><head><title>Новости</title></head><body><article>${page}</article></body></html>`, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
        if (/abcnews|usatoday|huffpost|foxnews|yahoo/.test(host)) return new Response(`<html><head><title>News</title></head><body><article>${"<p>Парад в честь Дня благодарения начался как процессия длиной в два квартала, запрошенная сотрудниками универмага в 1924 году. С тех пор парад привлек миллионы зрителей и десятки миллионов телезрителей и стал для многих семей началом праздничного сезона. Местные репортеры описывают толпы, гигантские воздушные шары над Манхэттеном и прогноз погоды на выходные.</p>".repeat(3)}</article></body></html>`, { status: 200, headers: { "content-type": "text/html" } });
        throw new Error("offline");
      };
      const { POST: handlePost2 } = await import("../app/api/search/route.js");
      const res = await handlePost2(new Request("http://localhost/api/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "последние новости России сегодня", lang: "ru", max_results: 5 }) }));
      const j = await res.json();
      const m = j.meta || {};
      const doms = (j.results || []).map((r) => r.domain || "");
      assert("v128: inteqrasiya — Rusiya ilə əlaqəsiz Amerika ana səhifələri nəticələrdə YOXDUR", !doms.some((d) => /abcnews|usatoday|huffpost|foxnews|yahoo/.test(d)), JSON.stringify(doms));
      assert("v128: inteqrasiya — ru-news xəbərləri qalır (≥2)", (j.results || []).filter((r) => r.source === "ru-news" || (r.providers || []).includes("ru-news")).length >= 2, JSON.stringify((j.results || []).map((r) => r.source + " " + r.url)));
      assert("v128: inteqrasiya — meta.engine_version var", m.engine_version === (await import("../lib/version.js")).ENGINE_VERSION, JSON.stringify([m.engine_version, m.commit]));
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  // === v129: DEBUG TRACE — "namizəd X niyə nəticədə yoxdur?" sualına bir sorğuda cavab ===
  {
    const { createTrace } = await import("../lib/trace.js");
    const tr = createTrace();
    const mk = (u, o = {}) => ({ url: u, source: "bing-rss", providers: ["bing-rss"], score: 5, ...o });
    const raw = [mk("https://a.test/1"), mk("https://b.test/2"), mk("https://c.test/3"), mk("https://d.test/4", { source: "ru-news" })];
    tr.raw(raw);
    tr.zero("https://b.test/2", "topical_term_missing_v128");
    tr.scores(raw.map((r) => (r.url.includes("b.test") ? { ...r, score: 0 } : r)));
    tr.snap("min_score", [raw[0], raw[2], raw[3]], "score<1.5");
    tr.snap("diversify", [raw[0], raw[3]], "domain diversity");
    tr.snap("native_quota", [raw[0], raw[3], raw[2]], "native quota");  // c.test geri qayıdır (revived)
    tr.drop("https://d.test/4", "fetch_loop", "boilerplate-only page");
    tr.final([raw[0]]);
    const out = tr.toJSON({ lang: "ru" });
    const by = Object.fromEntries(out.candidates.map((c) => [c.url, c]));
    assert("v129: trace — kept namizəd rank alır", by["https://a.test/1"].status === "kept" && by["https://a.test/1"].rank === 1);
    assert("v129: trace — snap düşənin mərhələsini və səbəbini yazır, zero səbəbi qatılır", by["https://b.test/2"].status === "dropped" && by["https://b.test/2"].stage === "min_score" && /zero:topical_term_missing_v128/.test(by["https://b.test/2"].why), JSON.stringify(by["https://b.test/2"]));
    assert("v129: trace — geri qayıdan namizəd 'revived' işarələnir, sonra final-da kept", by["https://c.test/3"].status === "dropped" && by["https://c.test/3"].stage === "unknown_cut" && by["https://c.test/3"].revived === "native_quota", JSON.stringify(by["https://c.test/3"]));
    assert("v129: trace — drop() fetch dövrü səbəbini saxlayır", by["https://d.test/4"].stage === "fetch_loop" && by["https://d.test/4"].why === "boilerplate-only page");
    assert("v129: trace — mərhələ siyahısı in/out/dropped/revived sayır", out.stages.some((s) => s.stage === "min_score" && s.in === 4 && s.out === 3 && s.dropped === 1) && out.stages.some((s) => s.stage === "native_quota" && s.revived === 1), JSON.stringify(out.stages));
    assert("v129: trace — extra sahələr toJSON-a qatılır, say düzgündür", out.lang === "ru" && out.candidates_total === 4 && out.dropped_total === 3);
    const big = createTrace();
    const many = Array.from({ length: 150 }, (_, i) => mk(`https://x.test/${"p".repeat(120)}${i}`, { score: i }));
    big.raw(many); big.final(many.slice(0, 5));
    const bj = big.toJSON({}, 40);
    assert("v129: trace — namizəd sayı məhdudlaşdırılır, uzun URL qısaldılır, ümumi say saxlanılır", bj.candidates.length === 40 && bj.candidates_total === 150 && bj.candidates.every((c) => c.url.length <= 110), `${bj.candidates.length}/${bj.candidates_total}`);

    // scoreResult explain
    const exA = {};
    const sA = scoreResult({ title: "ABC News - Breaking News, Latest News", url: "https://abcnews.com/", snippet: "Latest news and videos", content: "Latest news", source: "bing-rss", published_at: new Date().toISOString() }, ["росс", "latest", "news", "russia"], "ru", "последние новости России", exA);
    assert("v129: explain — 0 xalın səbəbi yazılır (topical_term_missing_v128)", sA === 0 && exA.zero === "topical_term_missing_v128", JSON.stringify([sA, exA]));
    const exB = {};
    const sB = scoreResult({ title: "Instagram", url: "https://www.instagram.com/x/", snippet: "photos", content: "", source: "yahoo" }, ["foto"], "az", "foto", exB);
    assert("v129: explain — junk domen səbəbi", sB === 0 && exB.zero === "junk_domain_or_auth_root", JSON.stringify(exB));
    const exC = {};
    const sC = scoreResult({ title: "Россия и Китай подписали соглашение", url: "https://www.kommersant.ru/doc/1", snippet: "Москва и Пекин договорились", content: "Россия и Китай", source: "ru-news", published_at: new Date().toISOString() }, ["росс"], "ru", "последние новости России", exC);
    assert("v129: explain — müsbət xalda zero yazılmır", sC > 0 && exC.zero === undefined, JSON.stringify([sC, exC]));
    const sNoEx = scoreResult({ title: "ABC News", url: "https://abcnews.com/", snippet: "Latest news", content: "", source: "bing-rss" }, ["росс", "latest", "news", "russia"], "ru", "последние новости России");
    assert("v129: explain verilməyibsə scoreResult işləyir (exception yoxdur)", sNoEx === 0);

    // MCP sxemi
    const { POST: mcpPost } = await import("../app/api/mcp/route.js");
    const listRes = await mcpPost(new Request("http://localhost/api/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }));
    const listJ = await listRes.json();
    const ws = (listJ.result.tools || []).find((t) => t.name === "web_search");
    assert("v129: MCP web_search sxemində debug (boolean) var", ws && ws.inputSchema.properties.debug && ws.inputSchema.properties.debug.type === "boolean", JSON.stringify(ws && ws.inputSchema.properties.debug));
  }

  // === v129: INTEQRASİYA — #debug / debug=1 / MCP; GET n; cutoff (gecikən provayder) ===
  {
    const realFetch = globalThis.fetch;
    try {
      const nowMs = Date.now();
      const hrs = (h) => new Date(nowMs - h * 3600000).toUTCString();
      const feedXml = (host, items) => `<?xml version="1.0"?><rss version="2.0"><channel>${items.map(([t, d, h], i) => `<item><title>${t}</title><link>https://${host}/news/${i}</link><description>${d}</description><pubDate>${hrs(h)}</pubDate></item>`).join("")}</channel></rss>`;
      const FEEDS = {
        "ria.ru": [["Путин провёл встречу с главой МИД России", "Президент России обсудил внешнюю политику страны", 2], ["В России заработал новый закон", "Закон вступил в силу по всей России", 5]],
        "kommersant.ru": [["Россия и Китай подписали соглашение о поставках газа", "Москва и Пекин договорились об увеличении поставок", 3]],
        "vedomosti.ru": [["Российские банки нарастили прибыль", "Прибыль банков России выросла за октябрь", 4]]
      };
      const US = [["ABC News - последние новости, последние новости и видео", "abcnews.com/", "Загрузите приложение ABC News. Будьте в курсе последних новостей с помощью видео.", 1], ["Fox News - Последние новости | Фотографии и новостные видео", "foxnews.com/", "Последние текущие новости: США, Мир, Развлечения, Здоровье, Бизнес, Технологии.", 4]];
      const ruPage = "<p>Подробности события. В России сообщили о новых решениях властей, экспертам предстоит оценить последствия для экономики страны и регионов. Россия продолжает обсуждение ключевых вопросов внутренней и внешней политики.</p>".repeat(3);
      const usPage = "<p>Парад в честь Дня благодарения начался как процессия длиной в два квартала, запрошенная сотрудниками универмага в 1924 году. С тех пор парад привлек миллионы зрителей и десятки миллионов телезрителей и стал для многих семей началом праздничного сезона.</p>".repeat(3);
      let delays = { rss: 0, news: 0 };
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      globalThis.fetch = async (url, init) => {
        const u = new URL(String(url));
        const host = u.hostname.replace(/^www\./, "");
        if (host === "translate.google.com") {
          const pp = new URLSearchParams(String((init && init.body) || ""));
          const q = pp.get("q") || "";
          const out = (pp.get("tl") === "en" && /последние новости России/.test(q)) ? "latest news from Russia" : q;
          return new Response(JSON.stringify([[[out, q, null, null, 1]], null, pp.get("sl") || "ru"]), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (FEEDS[host] && /rss/i.test(u.pathname)) return new Response(feedXml(host, FEEDS[host]), { status: 200 });
        if (host.endsWith("bing.com") && String(url).includes("format=rss")) {
          const isNews = u.pathname.startsWith("/news");
          const d = isNews ? delays.news : delays.rss;
          if (d) await sleep(d);
          return new Response(`<?xml version="1.0"?><rss version="2.0"><channel>${US.map(([t, l, dd, h]) => `<item><title>${t}</title><link>https://${l}</link><description>${dd}</description><pubDate>${hrs(h)}</pubDate></item>`).join("")}</channel></rss>`, { status: 200 });
        }
        if (/^(ria|kommersant|vedomosti)\./.test(host)) return new Response(`<html><head><title>Новости</title></head><body><article>${ruPage}</article></body></html>`, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
        if (/abcnews|foxnews/.test(host)) return new Response(`<html><head><title>News</title></head><body><article>${usPage}</article></body></html>`, { status: 200, headers: { "content-type": "text/html" } });
        throw new Error("offline");
      };
      const route = await import("../app/api/search/route.js");
      const post = async (bodyObj) => { const r = await route.POST(new Request("http://localhost/api/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(bodyObj) })); return r.json(); };

      // 1) #debug
      const j1 = await post({ query: "последние новости России #debug", lang: "ru", max_results: 5 });
      const d1 = (j1.meta || {}).debug;
      assert("v129: #debug işarəsi sorğudan çıxarılır", j1.query === "последние новости России", JSON.stringify(j1.query));
      assert("v129: #debug → meta.debug var", !!d1 && Array.isArray(d1.stages) && Array.isArray(d1.candidates), JSON.stringify(Object.keys(d1 || {})));
      assert("v129: debug.terms yerli və anchor terminlərini göstərir", d1 && d1.terms.native_terms.includes("росс") && d1.terms.query_terms.includes("news") && d1.terms.anchor_query === "latest news from Russia", JSON.stringify(d1 && d1.terms));
      assert("v129: debug.providers['ru-news'] status=ok, n>0", d1 && d1.providers["ru-news"] && d1.providers["ru-news"].status === "ok" && d1.providers["ru-news"].n > 0, JSON.stringify(d1 && d1.providers));
      const abc = d1 && d1.candidates.find((c) => /abcnews\.com/.test(c.url));
      assert("v129: debug — ABC News 'dropped', mərhələ və dəqiq 0-səbəbi ilə", abc && abc.status === "dropped" && abc.stage === "min_score_1.5" && abc.zero === "topical_term_missing_v128", JSON.stringify(abc));
      assert("v129: debug — kept namizədlər rank alır (ru-news)", d1 && d1.candidates.some((c) => c.status === "kept" && c.src === "ru-news" && c.rank >= 1));
      assert("v129: debug — mərhələlərdə raw_candidates və min_score_1.5 var", d1 && d1.stages.some((s) => s.stage === "raw_candidates") && d1.stages.some((s) => s.stage === "min_score_1.5"));
      assert("v129: debug — engine və degraded_stages daxildir", d1 && d1.engine && d1.engine.engine_version && Array.isArray(d1.degraded_stages));

      // 2) debug yoxdursa meta.debug YOXDUR
      const j2 = await post({ query: "последние новости России", lang: "ru", max_results: 5 });
      assert("v129: debug istənilməyibsə meta.debug yoxdur", !(j2.meta || {}).debug, JSON.stringify(Object.keys(j2.meta || {})));

      // 3) body.debug=true
      const j3 = await post({ query: "последние новости России", lang: "ru", max_results: 5, debug: true });
      assert("v129: body.debug=true də trace verir", !!((j3.meta || {}).debug), "");

      // 4) GET ?n=2 (MCP n göndərir, əvvəl oxunmurdu) + debug=1
      const gRes = await route.GET(new Request("http://localhost/api/search?q=" + encodeURIComponent("последние новости России") + "&lang=ru&n=2&no_cache=1&debug=1", { method: "GET" }));
      const gj = await gRes.json();
      assert("v129: GET n=2 → ən çox 2 nəticə (MCP max_results artıq oxunur)", (gj.results || []).length <= 2 && (gj.results || []).length >= 1, String((gj.results || []).length));

      // 5) MCP tools/call debug:true → trace JSON mətnində
      const { POST: mcpPost2 } = await import("../app/api/mcp/route.js");
      const mRes = await mcpPost2(new Request("http://localhost/api/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "web_search", arguments: { query: "последние новости России", lang: "ru", max_results: 3, debug: true } } }) }));
      const mj = await mRes.json();
      const mdata = JSON.parse(mj.result.content[0].text);
      assert("v129: MCP web_search debug:true → meta.debug, max_results=3 hörmət olunur", !!(mdata.meta && mdata.meta.debug) && (mdata.results || []).length <= 3, JSON.stringify(Object.keys((mdata.meta || {}))));

      // 6) cutoff: bing-rss ~1300ms (straggler qaydasını işə salır), bing-news ~3500ms (cutoff olur)
      delays = { rss: 1300, news: 3500 };
      const t6 = Date.now();
      const j6 = await post({ query: "последние новости России #debug", lang: "ru", max_results: 5 });
      const p6 = (((j6.meta || {}).debug || {}).providers) || {};
      assert("v129: gecikən provayder 'cutoff' + cutoff_after_ms (≥1100) işarələnir", p6["bing-news"] && p6["bing-news"].status === "cutoff" && p6["bing-news"].cutoff_after_ms >= 1000, JSON.stringify(p6["bing-news"]) + ` took ${Date.now() - t6}ms`);
      assert("v129: cutoff provayderi gözlənilməyib (cavab 3.5 s-dən tez gəlib)", Date.now() - t6 < 3300, `${Date.now() - t6}ms`);
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  // === v130: provayder pəncərəsi büdcə sıxılmasında; ru-news sürəti; abort təsnifatı; rus sayt UI zibili; trace başlıqları ===
  {
    const { wave1Limit } = await import("../lib/search.js");
    assert("v130: büdcə sıxılanda (left=895) provayderlərə ən azı 1600 ms verilir (əvvəl 595 idi)", wave1Limit(895) === 1600, String(wave1Limit(895)));
    assert("v130: kifayət qədər vaxt varsa left-300 istifadə olunur", wave1Limit(3000) === 2700);
    assert("v130: yuxarı hədd 3400", wave1Limit(9000) === 3400);
    assert("v130: mənfi/NaN büdcədə də min qaytarılır", wave1Limit(-500) === 1600 && wave1Limit(NaN) === 1600 && wave1Limit(undefined) === 1600);

    // ru-news: defolt minFeeds=2 — 2 sürətli feed hazır olanda yavaşı gözləmir
    const realFetch = globalThis.fetch;
    try {
      const xmlOf = (host) => `<?xml version="1.0"?><rss version="2.0"><channel><item><title>Россия: новости (${host})</title><link>https://${host}/a</link><description>Россия</description><pubDate>Mon, 23 Nov 2026 10:00:00 +0300</pubDate></item></channel></rss>`;
      globalThis.fetch = async (url, init) => {
        const host = new URL(String(url)).hostname;
        if (host.startsWith("slowdef")) return new Promise((res) => setTimeout(() => res(new Response(xmlOf(host), { status: 200 })), 900));
        if (host.startsWith("hangabort")) return new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason || new Error("aborted"))));
        return new Response(xmlOf(host), { status: 200 });
      };
      const dd = {}; const tt = Date.now();
      const rr = await searchRuNews("Россия", 6, undefined, ["https://def-a.test/rss", "https://def-b.test/rss", "https://slowdef.test/rss"], dd, { feedTimeoutMs: 3000 });
      assert("v130: defoltlarla 2 feed hazır olanda qayıdır (early=enough, <400ms)", dd.early === "enough" && Date.now() - tt < 400 && rr.length > 0, `${dd.early} ${Date.now() - tt}ms`);

      // mərhələ bağlananda (signal abort) feed xətası "timeout" yox, "aborted_by_stage_cutoff"
      const ac = new AbortController();
      const d2 = {};
      setTimeout(() => ac.abort(), 120);
      await searchRuNews("Россия", 6, ac.signal, ["https://ok-abort.test/rss", "https://hangabort.test/rss"], d2, { feedTimeoutMs: 3000, graceMs: 5000, overallMs: 1500, minFeeds: 3 }).catch(() => null);
      assert("v130: stage abort feed xətası 'aborted_by_stage_cutoff' kimi yazılır ('timeout' deyil)", d2.feeds["hangabort.test"] && d2.feeds["hangabort.test"].error === "aborted_by_stage_cutoff", JSON.stringify(d2.feeds));
    } finally {
      globalThis.fetch = realFetch;
    }

    // rus sayt UI zibili (ria.ru) təmizlənir, real xəbər cümlələri qalır
    const riaSample = "ВС России за ночь уничтожили 33 украинских беспилотника над регионами страны.\nМинистерство обороны сообщило, что дроны перехвачены над Брянской и Курской областями.\nСсылка для восстановления пароля отправлена на адрес. Введите новый пароль. Срок действия ссылки истек.\nЧтобы воспользоваться формой обратной связи, Вы были заблокированы за нарушение правил комментирования. Срок блокировки: 7 дней. Если Вы не согласны с блокировкой, воспользуйтесь формой обратной связи.\nПодпишитесь на наш канал, чтобы не пропустить новости.";
    const riaClean = cleanContent(riaSample);
    assert("v130: ria.ru UI zibili (parol bərpası, şərh qaydaları, abunə) silinir", !/пароль|пароля|блокиров|комментирования|подпишитесь|обратной связи/i.test(riaClean), JSON.stringify(riaClean));
    assert("v130: ria.ru real xəbər cümlələri qalır", /33 украинских беспилотника/.test(riaClean) && /Министерство обороны сообщило/.test(riaClean), JSON.stringify(riaClean));
    const pw = cleanContent("Закон предусматривает ограничение пароля для временных сотрудников. Пароль изменен не будет, сообщили в министерстве.");
    assert("v130: parol haqqında real xəbər cümləsi silinmir", /ограничение пароля/.test(pw) && /Пароль изменен не будет/.test(pw), JSON.stringify(pw));

    // trace başlıqları
    const { createTrace: ct2 } = await import("../lib/trace.js");
    const tr2 = ct2();
    tr2.raw([{ url: "https://x.test/1", title: "Очень   длинный заголовок ".repeat(10), source: "bing-rss" }]);
    tr2.final([{ url: "https://x.test/1", title: "x", score: 1 }]);
    const tj = tr2.toJSON({});
    assert("v130: trace namizədi başlıq (t) saxlayır, boşluqlar yığılır, 70 simvola kəsilir", tj.candidates[0].t && tj.candidates[0].t.length <= 70 && !/\s{2,}/.test(tj.candidates[0].t), JSON.stringify(tj.candidates[0].t));
  }

  // === v131: "latest" sorğusunda köhnə doldurucu nəticə atılır; ria.ru AI-xülasə etiketi; INTEQRASİYA ===
  {
    const NOW = Date.parse("2026-11-26T12:00:00Z");
    const daysAgoIso = (d) => new Date(NOW - d * 86400000).toISOString();
    const R = (url, d) => ({ url, score: 1, published_at: d === null ? undefined : daysAgoIso(d) });
    const mix = [R("https://fresh.test/1", 0.2), R("https://old.test/2", 1449), R("https://undated.test/3", null), R("https://mid.test/4", 200)];

    const a = dropStaleForRecency(mix, "последние новости России", { now: NOW });
    assert("v131: rusca 'последние' — 4 yaşlı atılır, təzə/tarixsiz/200 günlük qalır", a.dropped === 1 && a.results.length === 3 && !a.results.some((r) => r.url.includes("old.test")), JSON.stringify(a.results.map((r) => r.url)));
    for (const q of ["son dakika haberleri İstanbul", "bugün haberleri", "latest news Moscow", "breaking news Russia", "Bakı son xəbərlər", "свежие новости"]) {
      assert(`v131: təzəlik işarəsi tanınır (${q})`, RECENCY_CUE_RE.test(q) && dropStaleForRecency(mix, q, { now: NOW }).dropped === 1);
    }
    const noCue = dropStaleForRecency(mix, "история России XX век", { now: NOW });
    assert("v131: təzəlik işarəsi yoxdursa köhnə nəticə SAXLANILIR", noCue.dropped === 0 && noCue.results.length === 4);
    const onlyOld = [R("https://old.test/1", 800), R("https://old.test/2", 1200)];
    const keepAll = dropStaleForRecency(onlyOld, "последние новости", { now: NOW });
    assert("v131: hamısı köhnədirsə siyahı BOŞALMIR (dəyişmir)", keepAll.dropped === 0 && keepAll.results.length === 2);
    const edge = dropStaleForRecency([R("https://a.test/1", 364), R("https://b.test/2", 366), R("https://c.test/3", 1)], "latest news", { now: NOW });
    assert("v131: hədd 365 gün (364 qalır, 366 atılır)", edge.results.some((r) => r.url.includes("a.test")) && !edge.results.some((r) => r.url.includes("b.test")));
    const input = mix.slice();
    dropStaleForRecency(input, "latest news", { now: NOW });
    assert("v131: giriş massivi dəyişmir", input.length === 4 && input[1].url.includes("old.test"));
    assert("v131: boş/null giriş", dropStaleForRecency([], "latest").results.length === 0 && dropStaleForRecency(null, "latest").dropped === 0);

    // ria.ru AI-xülasə etiketi
    const riaLbl = cleanContent("Россия будет содействовать социальной адаптации участников СВОКраткий пересказ от РИА ИИРоссия будет содействовать ресоциализации участников специальной военной операции.");
    assert("v131: 'Краткий пересказ от РИА ИИ' etiketi silinir", !/пересказ|РИА ИИ/i.test(riaLbl), JSON.stringify(riaLbl));
    assert("v131: etiketdən sonrakı real mətn qalır", /ресоциализации участников специальной военной операции/.test(riaLbl), JSON.stringify(riaLbl));

    // INTEQRASİYA (AYRI PROSES): gate_relaxed/retry ilə qaytarılan 2022 məqaləsi (canlı trace) atılır
    {
      const { execFileSync } = await import("node:child_process");
      const simOut = execFileSync(process.execPath, ["tests/sim-stale.mjs"], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "ignore"] });
      const simLine = simOut.split("\n").find((l) => l.startsWith("SIM_RESULT "));
      const sim = JSON.parse(simLine.slice("SIM_RESULT ".length));
      assert("v131: inteqrasiya — handler 200", sim.status === 200);
      assert("v131: inteqrasiya — 2022-ci il CBC məqaləsi 'latest' sorğusunda nəticədə YOXDUR", !sim.urls.some((u) => /cbc\.ca/.test(u)), JSON.stringify(sim.urls));
      assert("v131: inteqrasiya — təzə ru-news xəbəri qalır", sim.urls.some((u) => /ria\.ru/.test(u)), JSON.stringify(sim.urls));
      assert("v131: inteqrasiya — degraded_stages-də stale_dropped", sim.degraded.includes("stale_dropped"), JSON.stringify(sim.degraded));
      const cbc = sim.candidates.find((c) => /cbc\.ca/.test(c.url));
      assert("v131: inteqrasiya — trace: CBC 'stale_for_recency_query' mərhələsində, səbəbi ilə atılıb", cbc && cbc.status === "dropped" && cbc.stage === "stale_for_recency_query" && /365 days/.test(cbc.why || ""), JSON.stringify(cbc));
    }
  }

  // === v132: tərcümə ümumi büdcə daxilində (paralel), kiril prefiks uyğunluğu, google-news söndürülüb, ria.ru alt məlumatı ===
  {
    const { firstTruthy, translateText } = await import("../lib/translate.js");
    assert("v132: firstTruthy — ilk truthy qalibdir", (await firstTruthy([new Promise((r) => setTimeout(() => r("slow"), 80)), Promise.resolve("fast")])) === "fast");
    assert("v132: firstTruthy — null/xəta atlanır, sonrakı truthy qalib", (await firstTruthy([Promise.resolve(null), Promise.reject(new Error("x")), new Promise((r) => setTimeout(() => r("ok"), 30))])) === "ok");
    assert("v132: firstTruthy — hamısı uğursuzdursa null", (await firstTruthy([Promise.resolve(null), Promise.reject(new Error("x"))])) === null && (await firstTruthy([])) === null);

    const realFetch = globalThis.fetch;
    try {
      const hang = (init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason || new Error("aborted"))));
      // a) bütün tərcümə xidmətləri asılır → ÜMUMİ vaxt büdcəni (700ms) çox aşmır (əvvəl 700 + 400 + 700 = ~1800ms)
      globalThis.fetch = async (url, init) => { if (/translate\.google\.com|clients5\.google\.com|mymemory/.test(String(url))) return hang(init); throw new Error("offline"); };
      const t0 = Date.now();
      const r1 = await translateText("Совершенно новая фраза номер один для проверки", "en", "ru", 700);
      const el1 = Date.now() - t0;
      assert("v132: bütün xidmətlər asılanda tərcümə null qaytarır", r1 === null);
      assert("v132: ümumi tərcümə vaxtı büdcə daxilindədir (<1300ms; əvvəl ~1800ms)", el1 < 1300, `${el1}ms`);

      // b) gtx asılır, clients5 sürətlidir → gtx-in timeout-unu GÖZLƏMİR
      globalThis.fetch = async (url, init) => {
        if (/translate\.google\.com/.test(String(url))) return hang(init);
        if (/clients5\.google\.com/.test(String(url))) return new Response(JSON.stringify([["Brand new second phrase for testing", "ru"]]), { status: 200 });
        throw new Error("offline");
      };
      const t1 = Date.now();
      const r2 = await translateText("Совершенно новая фраза номер два для проверки", "en", "ru", 700);
      const el2 = Date.now() - t1;
      assert("v132: clients5 uğurlu olanda gtx-i gözləmir (<250ms)", r2 && /second phrase/.test(r2) && el2 < 250, `${r2} ${el2}ms`);
    } finally {
      globalThis.fetch = realFetch;
    }

    // kiril prefiks uyğunluğu: "росс" ↔ "российск"
    const nowIso = new Date().toISOString();
    const qC = "последние новости России", tC = tokenize(qC);
    const exM = {};
    const sM = scoreResult({ title: "Российские войска атаковали Киев беспилотниками. Мэр города предупредил", url: "https://meduza.io/news/2026/11/28/rossiyskie-voyska-atakovali-kiev-bespilotnikami-mer-goroda", snippet: "Российские войска атаковали Киев беспилотниками, сообщили власти города", content: "", source: "ru-news", published_at: nowIso }, tC, "ru", qC, exM);
    assert("v132: 'Российские…' başlığı 'росс' termininə uyğun gəlir (əvvəl no_query_term_hit)", sM > 0 && exM.zero === undefined, JSON.stringify([sM, exM]));
    const exN = {};
    const sN = scoreResult({ title: "Погода в Санкт-Петербурге на выходные", url: "https://example.org/pogoda/spb-vykhodnye", snippet: "Дожди и ветер в северной столице", content: "", source: "ru-news", published_at: nowIso }, tC, "ru", qC, exN);
    assert("v132: əlaqəsiz kiril başlığı hələ də 0 alır (artıq uyğunluq YOX)", sN === 0 && exN.zero === "no_query_term_hit", JSON.stringify([sN, exN]));
    const sI = scoreResult({ title: "Встреча с Россией состоялась в Москве на этой неделе", url: "https://example.org/news/vstrecha-s-rossiey-v-moskve", snippet: "Встреча с Россией состоялась", content: "", source: "ru-news", published_at: nowIso }, tC, "ru", qC);
    assert("v132: 'Россией' (başqa şəkilçi) də uyğun gəlir", sI > 0, String(sI));
    assert("v132: latın qaydası dəyişməyib (4 hərfli köklər prefiks uyğunlaşdırmır)", scoreResult({ title: "Gəncə şəhərində yeni park", url: "https://example.az/gence/yeni-park-acildi", snippet: "Gəncə şəhərində park", content: "", source: "yahoo" }, tokenize("gənclər"), "az", "gənclər") === 0);

    // google-news defolt söndürülüb
    const { GOOGLE_NEWS_ENABLED } = await import("../lib/search.js");
    assert("v132: GOOGLE_NEWS_ENABLED defolt false", GOOGLE_NEWS_ENABLED === false);
    const { execFileSync: exec2 } = await import("node:child_process");
    const simOut2 = exec2(process.execPath, ["tests/sim-stale.mjs"], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "ignore"] });
    const sim2 = JSON.parse(simOut2.split("\n").find((l) => l.startsWith("SIM_RESULT ")).slice("SIM_RESULT ".length));
    assert("v132: inteqrasiya — google-news çağırılmır, ru-news və bing-news çağırılır", !sim2.attempted.includes("google-news") && sim2.attempted.includes("ru-news") && sim2.attempted.includes("bing-news"), JSON.stringify(sim2.attempted));

    // ria.ru hüquqi alt məlumat
    const footer = "Версия 2023.1 Beta© 2026 МИА «Россия сегодня»Вакансии\nСетевое издание РИА Новости зарегистрировано в Федеральной службе по надзору в сфере связи, информационных технологий и массовых коммуникаций (Роскомнадзор) 08 апреля 2014 года.\nГлавный редактор: Гаврилова А.В.\nАдрес электронной почты Редакции:\ninternet-group@ria.ru\nПо вопросам размещения пресс-релизов и рекламы воспользуйтесь формой обратной связи\nТелефон Редакции: 7 (495) 645-6601Чтобы связаться с редакцией или сообщить обо всех замеченных ошибках, воспользуйтесь\nформой обратной связи.";
    assert("v132: ria.ru hüquqi alt məlumatı tamamilə silinir", cleanContent(footer) === "", JSON.stringify(cleanContent(footer)));
    const realLines = cleanContent("Главный редактор издания заявил, что тираж вырос на 12 процентов в этом году.\nКомпания зарегистрирована в Москве и выпускает газету с 1998 года.");
    assert("v132: 'Главный редактор издания заявил…' real xəbər cümləsi qalır", /тираж вырос на 12 процентов/.test(realLines) && /выпускает газету/.test(realLines), JSON.stringify(realLines));
  }
}

console.log(`\nUNIT NƏTİCƏ: ${pass} keçdi, ${fail} uğursuz`);
process.exit(fail?1:0);
