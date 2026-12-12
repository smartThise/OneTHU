/** OneGUI reorganized component contracts: verifies context wiring, a11y, DOM prop hygiene,
 * CSS class alignment, and StyleDirector parity without a browser.
 * Run: node tools/onegui-components-test.mjs
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import ts from "typescript";

const require = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const h = React.createElement;

const loaded = new Map();
function load(path) {
  path = resolve(path);
  if (!existsSync(path) && path.endsWith(".js")) {
    path = [path.slice(0, -3) + ".ts", path.slice(0, -3) + ".tsx"].find(existsSync);
  }
  assert.ok(path, `resolvable import: ${path}`);
  if (loaded.has(path)) return loaded.get(path).exports;
  const mod = { exports: {} };
  loaded.set(path, mod);
  const js = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: path,
  }).outputText;
  const localRequire = (name) => (name.startsWith(".") ? load(resolve(dirname(path), name)) : require(name));
  new Function("require", "module", "exports", js)(localRequire, mod, mod.exports);
  return mod.exports;
}

const gui = load("packages/gui/src/index.ts");
let passed = 0;
const check = (cond, msg) => {
  assert.ok(cond, msg);
  passed += 1;
};

// 1. RadioGroupContext propagates value, name, and disabled to child Radios
{
  const html = renderToStaticMarkup(
    h(gui.RadioGroup, { value: "b", name: "plan", disabled: true, onChange() {} },
      h(gui.Radio, { value: "a", label: "Alpha" }),
      h(gui.Radio, { value: "b", label: "Beta" }),
    ),
  );
  check(html.includes('name="plan"'), "RadioGroup propagates name to Radios");
  check((html.match(/checked=""/g) ?? []).length === 1 && /<input[^>]*value="b"[^>]*checked=""|<input[^>]*checked=""[^>]*value="b"/.test(html), "RadioGroup marks only matching Radio checked");
  check((html.match(/disabled=""/g) ?? []).length === 2, "RadioGroup propagates disabled to child Radios");
}

// 2. Field wires real <label htmlFor>, control id, aria-describedby, and aria-invalid
{
  const html = renderToStaticMarkup(
    h(gui.Field, { label: "Username", error: "Required", required: true },
      h(gui.Input, { defaultValue: "" }),
    ),
  );
  const forMatch = /<label class="og-field-label" for="([^"]+)"/.exec(html);
  check(Boolean(forMatch), "Field renders semantic <label htmlFor>");
  check(html.includes(`id="${forMatch[1]}"`), "Input receives Field's controlId");
  check(html.includes('aria-invalid="true"'), "Input inherits Field error invalid state");
  check(html.includes(`aria-describedby="${forMatch[1]}-msg"`), "Input links to Field error via aria-describedby");
}

// 3. Table align="left" maps to og-table__left (never og-table__center)
{
  const html = renderToStaticMarkup(
    h(gui.Table, {
      columns: [
        { key: "l", title: "L", align: "left", value: (r) => r.v },
        { key: "c", title: "C", align: "center", value: (r) => r.v },
        { key: "r", title: "R", align: "right", value: (r) => r.v },
      ],
      rows: [{ id: "1", v: "x" }],
      rowKey: (r) => r.id,
    }),
  );
  check(html.includes('class="og-table__left"'), 'Table align="left" renders og-table__left');
  check(html.includes('class="og-table__center"'), 'Table align="center" renders og-table__center');
  check(html.includes('class="og-table__right"'), 'Table align="right" renders og-table__right');
}

// 4. AccordionContext works with a single child and Fragment children
{
  const single = renderToStaticMarkup(
    h(gui.Accordion, { defaultOpenKeys: ["only"] },
      h(gui.AccordionItem, { id: "only", title: "Solo" }, "Body"),
    ),
  );
  check(single.includes("og-accordion-item is-open") && single.includes('aria-expanded="true"'), "Accordion opens single AccordionItem via Context");

  const frag = renderToStaticMarkup(
    h(gui.Accordion, { defaultOpenKeys: ["f2"] },
      h(React.Fragment, null,
        h(gui.AccordionItem, { id: "f1", title: "One" }, "A"),
        h(gui.AccordionItem, { id: "f2", title: "Two" }, "B"),
      ),
    ),
  );
  check((frag.match(/og-accordion-item is-open/g) ?? []).length === 1, "Accordion opens Fragment-wrapped item via Context");
}

// 5. Base DOM prop hygiene (no titleAttr leak, forwards id/data-testid/scope)
{
  const html = renderToStaticMarkup(
    h(gui.Stack, { id: "stk", scope: "s.demo", "data-testid": "t-stk", titleAttr: "StackTip" },
      h(gui.Text, { id: "txt", titleAttr: "TextTip", "data-testid": "t-txt" }, "Hello"),
      h(gui.Toolbar, { id: "tb", scope: "tb.scope" }, "Tools"),
      h(gui.Card, { id: "crd", pad: "sm", interactive: true, radius: "lg" }, "CardBody"),
      h(gui.SearchField, { scope: "sf.scope", defaultValue: "q" }),
    ),
  );
  check(!html.includes("titleAttr"), "No component leaks titleAttr to DOM");
  check(html.includes('id="stk"') && html.includes('data-og-scope="s.demo"') && html.includes('title="StackTip"'), "Stack forwards base DOM props");
  check(html.includes('id="txt"') && html.includes('title="TextTip"'), "Text forwards id and title without leak");
  check(html.includes('id="tb"') && html.includes('data-og-scope="tb.scope"'), "Non-sticky Toolbar preserves scope");
  check(html.includes("og-surface--p-sm") && html.includes("og-surface--r-lg") && html.includes("is-interactive"), "Card emits pad, radius, and is-interactive classes");
  check(html.includes('data-og-scope="sf.scope"'), "SearchField forwards scope to InputShell");
}

// 6. NumberField disabled state & size modifier & prop hygiene
{
  const html = renderToStaticMarkup(
    h(gui.NumberField, { defaultValue: 5, disabled: true, size: "sm", titleAttr: "NumTip" }),
  );
  check(html.includes("og-number--sm"), "NumberField applies size modifier");
  check((html.match(/og-number-btn[^>]*disabled=""/g) ?? []).length === 2, "NumberField disables both stepper buttons when disabled");
  check(!html.includes("titleAttr"), "NumberField does not leak titleAttr");
}

// 7. Select combobox semantics & zero native <select>
{
  const html = renderToStaticMarkup(
    h(gui.Select, { value: "a", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }], "aria-label": "Pick" }),
  );
  check(html.includes('role="combobox"') && html.includes('aria-haspopup="listbox"'), "Select trigger has combobox semantics");
  check(!html.includes("<select"), "Select renders no native <select>");
}

// 8. Slider & RangeSlider semantics + format
{
  const html = renderToStaticMarkup(
    h(React.Fragment, null,
      h(gui.Slider, { defaultValue: 40, showValue: true, format: (v) => `${v}%` }),
      h(gui.RangeSlider, { defaultValue: [10, 80], showValue: true, format: (v) => `${v}px` }),
    ),
  );
  check(html.includes("40%") && html.includes("10px–80px"), "Slider and RangeSlider honor format prop");
  check((html.match(/role="slider"/g) ?? []).length === 3, "Slider + RangeSlider render 3 accessible slider thumbs");
}

// 9. Tabs, VerticalTabs, Segment roving tabIndex
{
  const html = renderToStaticMarkup(
    h(React.Fragment, null,
      h(gui.Tabs, { variant: "segmented", block: true, value: "b", onChange() {}, items: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }),
      h(gui.VerticalTabs, { value: "a", onChange() {}, items: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }),
      h(gui.Segment, { value: "b", onChange() {}, options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] }),
    ),
  );
  check(html.includes("og-tabs--segmented") && html.includes("og-tabs--block"), "Tabs supports segmented + block variants");
  check((html.match(/tabindex="0"/g) ?? []).length === 3, "Each tablist/radiogroup has exactly one roving tabIndex=0");
  check((html.match(/tabindex="-1"/g) ?? []).length >= 3, "Inactive tabs/segments use tabIndex=-1");
}

// 10. Display fixes: Pagination size, Timeline class, KeyValue Fragment, IconBtn class dedup
{
  const html = renderToStaticMarkup(
    h(React.Fragment, null,
      h(gui.Pagination, { page: 2, pageCount: 5, size: "lg", onChange() {} }),
      h(gui.Timeline, { items: [{ time: "10:00", title: "Start", sub: "Detail" }] }),
      h(gui.KeyValue, { rows: [{ k: "K", v: "V" }] }),
      h(gui.IconBtn, { label: "Close", icon: h(gui.IconX, { size: "sm" }), variant: "ghost", tone: "error" }),
    ),
  );
  check(html.includes("og-pagination--lg"), "Pagination honors size prop");
  check(html.includes("og-timeline-sub") && !html.includes("og-accordion-sub"), "Timeline uses its own .og-timeline-sub class");
  check(!html.includes("display:contents"), "KeyValue uses Fragment instead of inline display:contents div");
  check(!html.includes("og-iconbtn--ghost") && !html.includes("og-iconbtn--t-error"), "IconBtn avoids duplicate variant/tone classes");
}

// 11. CSS fixes: Slider fill width, Avatar monotonic lg size, Card pad variable, Surface is-interactive
{
  const formCss = readFileSync("packages/gui/src/styles/form.css", "utf8");
  const displayCss = readFileSync("packages/gui/src/styles/display.css", "utf8");
  const cardCss = readFileSync("packages/gui/src/styles/card.css", "utf8");
  check(/\.og-slider-fill\s*\{[^}]*width:\s*var\(--og-c-slider-pos/.test(formCss), "Slider fill reads --og-c-slider-pos width");
  check(/\.og-avatar--lg\s*\{[^}]*--og-ctl-h-lg/.test(displayCss), "Avatar lg size uses --og-ctl-h-lg (strictly larger than md)");
  check(/\.og-ring--t-info\s+\.og-ring-fill/.test(displayCss), "Ring defines info tone fill");
  check(/\.og-surface\.is-interactive/.test(cardCss), "Surface CSS matches .is-interactive state");
  check(/\.og-card-body\s*\{[^}]*var\(--og-c-card-pad/.test(cardCss), "Card body reads --og-c-card-pad");
}

// 12. StyleDirector.resolveAxes parity with runtime accent tokens
{
  const resolved = gui.resolveAxes({ theme: { id: "t", accent: "#2865a8" } }, "light");
  for (const key of ["--og-accent", "--og-accent-strong", "--og-accent-soft", "--og-accent-soft-line", "--og-accent-on", "--og-accent-quiet", "--og-ring", "--og-selected", "--og-accent-inverse"]) {
    check(Boolean(resolved[key]), `resolveAxes computes ${key}`);
  }
}

console.log(`OneGUI component contracts: ${passed} checks passed.`);
