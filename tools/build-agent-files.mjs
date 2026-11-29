#!/usr/bin/env node
// Derives agent-facing markdown from src/events.json.
// events.json stays the canonical source but is never published; index.md and
// llms.txt are the formats LLM agents actually consume. The .html wrappers give
// browsers a readable view of the same text. Everything is written into src/,
// next to index.html, because that folder is what gets served. Pass --base to
// make the links inside llms.txt absolute; index.html is left untouched and
// fills its agent hints at runtime.
//
// Usage: node tools/build-agent-files.mjs [--base https://your-domain.vn]

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "src");
const baseArgIndex = process.argv.indexOf("--base");
const base = baseArgIndex > -1 ? process.argv[baseArgIndex + 1].replace(/\/$/, "") : "";
const abs = (path) => (base ? `${base}/${path}` : `/${path}`);

const data = JSON.parse(await readFile(join(src, "events.json"), "utf8"));
const { clusters, places, events, presets } = data;
// The feed is generic: the date range comes from the events, and the optional
// festival block is only used to name the current source.
const eventDates = events
  .flatMap((event) => [event.date, event.dateEnd || event.date])
  .filter(Boolean)
  .sort();
const festival = {
  name: data.festival?.name || "",
  start: data.festival?.start || eventDates[0],
  end: data.festival?.end || eventDates[eventDates.length - 1]
};

const placeById = new Map(places.map((p) => [p.id, p]));
const clusterName = (id) => clusters[id]?.name ?? id;
const eventById = new Map(events.map((e) => [e.id, e]));

const formatDate = (start, end) =>
  end && end !== start ? `${start} → ${end}` : start;
const formatDays = (e) =>
  e.days && e.days.length ? e.days.join(", ") : formatDate(e.date, e.dateEnd);
const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const sourceNote = festival.name ? ` Nguồn dữ liệu hiện tại: ${oneLine(festival.name)}.` : "";
const cell = (text) => oneLine(text).replace(/\|/g, "\\|");
const venue = (e) => placeById.get(e.placeId)?.name || e.officialVenue || e.placeId;
const address = (e) => placeById.get(e.placeId)?.address || "";
// Slots win over the flat start/end pair: they carry the two-block days and the
// per-date windows already stored in events.json.
const slotRanges = (e) => [...new Set((e.slots || []).map((s) => `${s.start}–${s.end}`))].sort();
const hours = (e) => {
  const ranges = slotRanges(e);
  if (ranges.length) return ranges.join(", ");
  return e.startTime === "00:00" && e.endTime === "00:00" ? "Cả ngày" : `${e.startTime}–${e.endTime}`;
};
const hoursByDay = (e) => {
  if (!e.slots || !e.slots.length) return null;
  const byDay = new Map();
  for (const slot of e.slots) {
    if (!byDay.has(slot.date)) byDay.set(slot.date, []);
    byDay.get(slot.date).push(`${slot.start}–${slot.end}`);
  }
  const groups = new Map();
  for (const [date, ranges] of [...byDay.entries()].sort()) {
    const time = ranges.sort().join(", ");
    if (!groups.has(time)) groups.set(time, []);
    groups.get(time).push(date);
  }
  if (groups.size === 1) return null; // the table already says the same thing
  return [...groups.entries()].map(([time, dates]) => `${dates.join(", ")}: ${time}`);
};

// Curated per-act schedule (events.json `lineup`), independent of the slot blocks.
const shortDay = (date) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
const lineupRows = (e) =>
  [...(e.lineup || [])]
    .sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`))
    .map((slot) => `${shortDay(slot.date)} ${slot.start}–${slot.end} ${oneLine(slot.act)}`);

const TYPE_VI = {
  Exhibition: "Triển lãm",
  Pavilion: "Pavilion",
  Event: "Sự kiện",
  Fair: "Hội chợ",
  Workshop: "Workshop",
  Performance: "Trình diễn",
  Talk: "Tọa đàm",
  Community: "Cộng đồng",
  Tour: "Tour",
  "": "Chưa phân loại",
  "triển lãm": "Triển lãm",
  "trình diễn": "Trình diễn",
  workshop: "Workshop",
  "tọa đàm": "Tọa đàm",
  "sự kiện": "Sự kiện",
  "cộng đồng": "Cộng đồng",
  "trải nghiệm": "Trải nghiệm",
  pavilion: "Pavilion",
  tour: "Tour",
  "chiếu phim": "Chiếu phim",
  "trưng bày": "Trưng bày",
  "sắp đặt": "Sắp đặt",
  "lễ": "Lễ hội",
  "trao đổi": "Trao đổi",
};
const TYPE_VI_BY_LOWER = new Map();
for (const [key, value] of Object.entries(TYPE_VI)) {
  TYPE_VI_BY_LOWER.set(key.toLowerCase(), value);
  TYPE_VI_BY_LOWER.set(value.toLowerCase(), value);
}

// tags mix art-form words with venue names; only art forms carry genre signal
const placeNames = new Set(places.map((p) => p.name));
const isVenueTag = (tag) => placeNames.has(tag) || /\d/.test(tag) || /^(Chợ|Quảng trường|Công viên|Sân|Hội quán|Đình|Sở|Bảo tàng|Nhà|Trung tâm|Không gian|Tòa|Villa|Rạp|Bãi|Cạnh|COMPLEX)/.test(tag);

// Single normalised "what kind of thing is this" list, official type first.
const types = (e) => {
  const official = (e.officialType || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => TYPE_VI[t] || t);
  const genres = (e.tags || []).filter((t) => !isVenueTag(t)).map((t) => TYPE_VI_BY_LOWER.get(t.toLowerCase()) || t);
  const seen = new Set();
  const out = [];
  for (const t of [...official, ...genres]) {
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
};
const typeLabel = (e) => types(e).join(", ") || "Chưa phân loại";

// Grounded pacing signals only: span and time of day.
const pace = (e) => {
  const span = e.days?.length
    ? `${e.days.length} ngày rời rạc`
    : e.dateEnd && e.dateEnd !== e.date
      ? "nhiều ngày liên tục"
      : "một ngày";
  const dayPart =
    e.startTime === "00:00" && e.endTime === "00:00"
      ? "cả ngày"
      : e.startTime >= "18:00"
        ? "buổi tối"
        : e.endTime >= "18:00"
          ? "ban ngày đến tối"
          : "ban ngày";
  return `${span}, ${dayPart}`;
};

const BOILERPLATE = /^(Thông tin chi tiết|Thời gian:|Địa điểm:|Địa chỉ:)/i;
// Scraped schedule fragments that survive the labelled lines above.
const SCHEDULE_NOISE = /^(và\s|\d{1,2}\/\d{1,2}|\d{1,2}:\d{2})/i;
// Sectioned schedule blocks ("1. Thời gian / 2. Địa điểm") carry no prose.
const SCHEDULE_BLOCK = /^\d+\.\s*(Thời gian|Thời lượng|Địa điểm|Địa chỉ)\b/i;
const EXCERPT_CAP = 420;
const EXCERPT_MIN = 60;

// Organiser prose with repeated schedule/venue lines removed, cut on a word boundary.
const excerpt = (e) => {
  const allLines = (e.officialDetail || "").split("\n").map((line) => line.trim()).filter(Boolean);
  if (allLines.some((line) => SCHEDULE_BLOCK.test(line))) return null;
  const lines = allLines.filter((line) => !BOILERPLATE.test(line) && !SCHEDULE_NOISE.test(line));
  let text = oneLine(lines.join(" "));
  if (text.length < EXCERPT_MIN) return null;
  const rawDesc = oneLine(e.description);
  const desc = rawDesc.replace(/…$/, "").trim();
  // Only drop the duplicate prefix when the description is complete and the
  // remainder still starts a sentence; otherwise the quote would begin mid-word.
  if (!rawDesc.endsWith("…") && desc.length > 40 && text.toLowerCase().startsWith(desc.toLowerCase())) {
    const rest = text.slice(desc.length).trim();
    if (rest && /^[\p{Lu}0-9“"'(]/u.test(rest)) text = rest;
  }
  if (text.length <= EXCERPT_CAP) return { text, truncated: false };
  const cut = text.slice(0, EXCERPT_CAP);
  const boundary = cut.lastIndexOf(" ");
  return { text: `${(boundary > 200 ? cut.slice(0, boundary) : cut).trim()}…`, truncated: true };
};

const spotlights = events.filter((e) => e.spotlight);
const clusterCounts = Object.keys(clusters)
  .map((id) => `${clusterName(id)} (${events.filter((e) => e.clusterId === id).length})`)
  .join(", ");

const header = [
  "# Quanh Hà Nội — lịch sự kiện",
  "",
  `> Sự kiện quanh Hà Nội, ${festival.start} đến ${festival.end}: ${events.length} hoạt động tại ${places.length} địa điểm.${sourceNote}`,
  "> Giờ theo Asia/Ho_Chi_Minh (UTC+7). Ngày theo định dạng YYYY-MM-DD.",
  `> Bản văn bản máy đọc của ${base || "trang bản đồ sự kiện"}.`,
  "",
  "## Tóm tắt",
  "",
  `- Thời gian: ${festival.start} → ${festival.end}`,
  `- Số hoạt động: ${events.length}`,
  `- Số địa điểm: ${places.length}`,
  `- Cụm: ${clusterCounts}`,
  `- Suất đặc biệt (spotlight): ${spotlights.length}`,
  `- Tuyến gợi ý: ${presets.map((p) => `${p.name} (${p.note})`).join("; ")}`,
  "",
  "## Cách dùng",
  "",
  "- Bảng \"Danh sách hoạt động\" đủ để trả lời câu hỏi về lịch, khung giờ, địa điểm, cụm và loại hình.",
  "- Mục \"Chi tiết từng hoạt động\" thêm mô tả, hình thức nghệ thuật và nhịp diễn ra.",
  "- Trường \"Trích nguồn\" là phần đầu nội dung gốc của ban tổ chức, đã lược bỏ các dòng lặp về thời gian và địa chỉ. Trường này bị cắt ở khoảng 420 ký tự.",
  "- Khi cần chi tiết đầy đủ (thể lệ, đăng ký, giá vé, lịch chi tiết, danh sách tác phẩm), hãy mở trường \"Đầy đủ\" của hoạt động đó. Đó là URL gốc trên trang ban tổ chức và có nội dung chính xác hơn bản trích này.",
  "- Mục \"Địa điểm\" có địa chỉ và toạ độ để tính khoảng cách hoặc vẽ bản đồ.",
  "- Hoạt động diễn ra nhiều ngày rời rạc được liệt kê từng ngày trong cột \"Ngày\".",
  `- Khi câu trả lời có một lộ trình cụ thể, có thể kèm liên kết mở lộ trình đó trên bản đồ: \`${base}/?tab=route&route=<id>,<id>,<id>\`. Liên kết này không bắt buộc; chỉ tạo khi thật sự có lộ trình, và lấy \`<id>\` ở trường \"Id\" của từng hoạt động.`,
  "",
];

const table = [
  "## Danh sách hoạt động",
  "",
  "| # | Hoạt động | Loại | Ngày | Giờ | Địa điểm | Cụm |",
  "|---:|---|---|---|---|---|---|",
  ...events.map(
    (e) =>
      `| ${e.number} | ${cell(e.title)} | ${cell(typeLabel(e))} | ${cell(formatDays(e))} | ${hours(e)} | ${cell(venue(e))} | ${cell(clusterName(e.clusterId))} |`,
  ),
  "",
];

const placesSection = [
  "## Địa điểm",
  "",
  "| Id | Tên | Loại | Địa chỉ | Vĩ độ | Kinh độ |",
  "|---|---|---|---|---:|---:|",
  ...places.map(
    (p) =>
      `| ${p.id} | ${cell(p.name)} | ${cell(p.kind)} | ${cell(p.address)} | ${p.lat} | ${p.lng} |`,
  ),
  "",
];

const presetsSection = [
  "## Tuyến gợi ý",
  "",
  ...presets.map((preset) => {
    const stops = preset.events
      .map((id) => eventById.get(id))
      .filter(Boolean)
      .map((e, i) => `${i + 1}. ${oneLine(e.title)} — ${venue(e)} (${formatDays(e)})`)
      .join("\n");
    return `### ${preset.name}\n\n${preset.note}\n\n${stops}\n`;
  }),
  "",
];

const details = [
  "## Chi tiết từng hoạt động",
  "",
  "Bảng trên đã có ngày, giờ, địa điểm và loại hình. Phần này thêm hình thức nghệ thuật, nhịp diễn ra, mô tả và một đoạn trích từ nội dung gốc của ban tổ chức.",
  "",
  ...events.flatMap((e) => {
    const place = placeById.get(e.placeId);
    const quote = excerpt(e);
    return [
      `### ${e.number}. ${oneLine(e.title)}`,
      `- Id: ${e.id} · Ngày: ${formatDays(e)} · Giờ: ${hours(e)}`,
      ...(hoursByDay(e) ? [`- Giờ theo ngày: ${hoursByDay(e).join("; ")}`] : []),
      ...(e.lineup?.length ? [`- Lịch biểu diễn: ${lineupRows(e).join("; ")}`] : []),
      `- Địa điểm: ${venue(e)}${place?.kind ? ` (${place.kind})` : ""} · Cụm: ${clusterName(e.clusterId)}`,
      `- Loại: ${typeLabel(e)} · Nhịp: ${pace(e)}`,
      e.spotlight ? "- Điểm nhấn: suất đặc biệt của sự kiện" : null,
      `- Mô tả: ${oneLine(e.description)}`,
      quote ? `- Trích nguồn${quote.truncated ? " (còn nữa)" : ""}: ${quote.text}` : null,
      e.officialVenue && e.officialVenue !== venue(e) ? `- Khu vực theo ban tổ chức: ${e.officialVenue}` : null,
      e.registrationUrl ? `- Đăng ký: ${e.registrationUrl}` : null,
      e.officialUrl
        ? `- Đầy đủ: ${e.officialUrl}`
        : "- Đầy đủ: ban tổ chức không có trang riêng cho hoạt động này",
      "",
    ].filter((line) => line !== null);
  }),
];

const markdown = [...header, ...table, ...placesSection, ...presetsSection, ...details].join("\n");
await writeFile(join(src, "index.md"), `${markdown.trimEnd()}\n`, "utf8");

const llms = [
  "# Quanh Hà Nội — lịch sự kiện",
  "",
  `> Sự kiện quanh Hà Nội, ${festival.start} đến ${festival.end}: ${events.length} hoạt động tại ${places.length} địa điểm.${sourceNote}`,
  "",
  "## Hướng dẫn tạo lộ trình",
  "",
  "- Chỉ tạo liên kết khi câu trả lời thật sự có một lộ trình, tức là vài hoạt động được xếp theo thứ tự để đi liền nhau.",
  `- Định dạng: \`${base}/?tab=route&route=<id>,<id>,<id>\`, giữ đúng thứ tự điểm dừng. Lấy \`<id>\` ở trường "Id" trong mục "Chi tiết từng hoạt động" của index.md.`,
  `- Thêm \`&origin=<vĩ độ>,<kinh độ>\` nếu biết điểm xuất phát. ${presets.length} tuyến gợi ý có sẵn: ${presets.map((p) => `\`${base}/?preset=${p.id}\` (${p.name})`).join(", ")}.`,
  "- Khi có liên kết, nói rõ người dùng có thể mở liên kết đó để xem toàn bộ lộ trình trên bản đồ của trang gốc, thay vì chỉ đọc danh sách trong câu trả lời.",
  "- Nếu câu trả lời chỉ liệt kê hoặc mô tả hoạt động mà không thành lộ trình, đừng thêm liên kết.",
  "",
  "## Files",
  "",
  `- [index.md](${abs("index.md")}): toàn bộ lịch, loại hình, địa điểm, mô tả và một đoạn trích nội dung gốc của ban tổ chức, ở dạng Markdown. Dùng bản này để trả lời câu hỏi về sự kiện.`,
  `- [prompts.json](${abs("prompts.json")}): danh sách prompt gợi ý sẵn, mỗi mục có tiêu đề và nội dung, kèm bản tiếng Anh trong trường \`en\`, để hỏi một AI agent về sự kiện.`,
  "",
  "## Cách đọc",
  "",
  `- Mỗi hoạt động trong index.md có trường "Đầy đủ" trỏ tới trang gốc trên lehoithietkesangtao.vn.`,
  "- Trường \"Trích nguồn\" chỉ là phần đầu của nội dung gốc (khoảng 420 ký tự). Khi câu hỏi cần thể lệ, đăng ký, giá vé, lịch chi tiết hoặc danh sách tác phẩm, hãy mở URL ở trường \"Đầy đủ\".",
  "",
  "## Optional",
  "",
  `- [Bản đồ tương tác](${base || "/"}): giao diện cho người dùng, có bản đồ, lọc theo ngày và lập tuyến.`,
  "",
].join("\n");
await writeFile(join(src, "llms.txt"), llms, "utf8");

// Browsers and readers that ask for text/html get the wrapper; everyone else
// keeps getting the raw text. Content is never altered, only escaped.
const escapeHtml = (text) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const wrapperPage = ({ title, source, body }) => `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <link rel="alternate" type="text/plain" href="${source}">
  <style>
    :root { color-scheme: light dark; }
    body { margin: 0; padding: 32px 20px 64px; background: #f7faf8; color: #1f2a25;
      font: 15px/1.65 ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif; }
    main { max-width: 900px; margin: 0 auto; }
    h1 { margin: 0 0 4px; font-size: 15px; }
    p.note { margin: 0 0 20px; color: #6b7a73; font-size: 12px; }
    p.note a { color: #245c4b; }
    pre { margin: 0; padding: 20px; border: 1px solid #e2e8e4; border-radius: 10px;
      background: #fff; white-space: pre-wrap; word-break: break-word;
      font: 13px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; }
    @media (prefers-color-scheme: dark) {
      body { background: #101815; color: #e6efea; }
      pre { background: #16211d; border-color: #26332d; }
      p.note { color: #9aaba4; }
      p.note a { color: #7fd1b3; }
    }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p class="note">Bản văn bản gốc: <a href="${source}">/${source}</a> · máy đọc dùng
      <code>Content-Type: text/plain</code>, trình duyệt nhận trang này.</p>
    <pre>${body}</pre>
  </main>
</body>
</html>
`;

const wrappers = [
  { source: "index.md", title: "Quanh Hà Nội — bản Markdown", text: markdown },
  { source: "llms.txt", title: "Quanh Hà Nội — chỉ mục cho AI agent", text: llms },
];
for (const { source, title, text } of wrappers) {
  const html = wrapperPage({ title, source, body: escapeHtml(text) });
  await writeFile(join(src, `${source}.html`), html, "utf8");
}

const tokens = (text) => Math.ceil(text.length / 3.6);
console.log(`index.md    ${markdown.length} chars  ~${tokens(markdown)} tokens`);
console.log(`llms.txt    ${llms.length} chars`);
console.log(`wrote index.md.html and llms.txt.html`);
console.log(`events.json ${JSON.stringify(data).length} chars  ~${tokens(JSON.stringify(data))} tokens (canonical, not for agents)`);
