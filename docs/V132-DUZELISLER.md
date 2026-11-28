# v132 — v131 canlı debug (28 Noyabr): tərcümə 2.5 s, kiril morfologiyası, ölü provayder

## Canlı nəticə (`последние новости России #debug`, `engine_version: v131`)
5 nəticə, hamısı bu günün rusdilli mənbələri, `confidence: high`:
1. `ria.ru/` (ana səhifə, xal 5.4) — `content` hüquqi alt məlumatdır ("зарегистрировано в Роскомнадзор… Главный редактор… формой обратной связи")
2. `mk.ru/news/` (bölmə, 5.4)
3. `meduza.io/feature/…` ✅ real məqalə (ru-news, 5.4)
4. `vesti.ru/ns/…` ✅ real məqalə (bing-news, 4.3)
5. `news.rambler.ru/` (ana səhifə, 3.7; `published_at` 2026-01-31 — homepage üçün etibarsız tarix)

**`search_timing`: `expand_ms: 2543`, `left_before_wave1_ms: 650`, `wave1_limit_ms: 1600`** → v130-dakı fərziyyə (pəncərə tərcümə səbəbindən sıxılır) TƏSDİQLƏNDİ və minimum 1600 ms işə düşdü. Üstəlik `translated: false`, `anchor_query: null` — 2.5 s boşuna getdi. Ümumi cavab 7.2 s.

## Kök səbəblər və düzəlişlər
| # | Problem | Düzəliş |
|---|---------|---------|
| 1 | `translateTextInner`: üç tərcümə cəhdi (gtx → clients5 → MyMemory) ARDICIL idi, hər biri ~tam timeout alırdı (1000+700+1000 ≈ 2.7 s) | gtx və clients5 PARALEL (ilk truthy qalib, `firstTruthy`), MyMemory yalnız ümumi büdcədən ≥500 ms qalıbsa; ümumi vaxt `timeoutMs`-i keçmir |
| 2 | meduza-nın 2 real xəbəri (`Российские войска атаковали Киев…`, `Атака ВСУ на российский корвет…`) `no_query_term_hit`: sorğu termini `росс` (4 hərf), prefiks uyğunluğu yalnız 5+ hərfdə işləyirdi (v45.3 latın üçün) | Kiril kökləri 4 hərfdən prefiks kimi uyğunlaşır (`росс` ↔ `российск`, `росси`). Latın qaydası dəyişmir |
| 3 | `google-news`: 10/10 nəticə `junk_domain_or_auth_root` (news.google.com JUNK_DOMAINS-dədir, redirect URL-lər açılmır) — hər sorğuda boş tapşırıq | Defolt SÖNDÜRÜLÜB (`GOOGLE_NEWS_PROVIDER=1` ilə qaytarılır) |
| 4 | ria.ru alt məlumatı `content` kimi qayıdır | `PROMO_LINE_RE` + `isJunkLine`: "зарегистрировано в Федеральной службе…", "Главный редактор:", "Адрес электронной почты Редакции", "Телефон Редакции", "воспользуйтесь формой обратной связи", yalnız e-poçt sətri, "© 20xx …" qısa sətri, bölünmüş "формой обратной связи." |

## Test
862 keçir (+14): `firstTruthy`, tərcümə vaxt büdcəsi (stub: bütün xidmətlər asılır → <1300 ms, əvvəl ~1800), clients5 sürətlidirsə gtx gözlənmir, kiril prefiks (müsbət/mənfi/başqa şəkilçi/latın dəyişmir), google-news çağırılmır (ayrı proses), ria.ru alt məlumatı (real "Главный редактор издания заявил…" cümləsi qalır).

## Bilinən məhdudiyyətlər / açıq qalanlar
- Ana səhifə nəticələri (`ria.ru/`, `news.rambler.ru/`) yüksək xal alır, tarix etibarsızdır (Bing RSS). Real məqalələr 2/5.
- `news.mail.ru` kimi "Россия" sözü olmayan rusdilli xəbərlər hələ də `no_query_term_hit`/aşağı xal alır (ccTLD təcrübəsi v131-də geri götürülmüşdü).
- Ümumi cavab 7.2 s idi (expand 2.5 s + wave 1.4 s + fetch 2.7 s); düzəliş yalnız tərcümə hissəsini azaldır, fetch mərhələsi toxunulmayıb.
- `retry_simplified` yolu v128 gating-indən yan keçir (v131 qeydi).
- Tərcümə paralel olduğundan Google-a eyni anda 2 sorğu gedir.
- Canlı provayderlərlə yoxlanmayıb.
