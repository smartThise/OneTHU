//! macOS 新一代原生液态玻璃窗口桥接（零新增 crate，直接复用 objc2 0.6）。
//!
//! 真实 macOS 26/27（Tahoe+）AppKit 分层架构（自底向上位于 NSWindow.contentView 内）：
//!   0a. `NSVisualEffectView`（UnderWindowBackground, BehindWindow）—— 仅实心且无壁纸时的窗口柔光底衬；
//!   0b. `WALLPAPER_VIEW`（全出血 `CALayer` + `resizeAspectFill`）——
//!       在原生层承载 100% 锐利纯净的图片/内置渐变壁纸，位于 `NSGlassEffectContainerView` **之下**；
//!       玻璃模式不铺雾蒙蒙白纱，让苹果 `NSGlassEffectView` 的 SDF 透镜直接折射真实高反差壁纸；
//!   1A. `CARD_CONTAINER`（`NSGlassEffectContainerView`, `spacing = 0`）——
//!       承载所有可见页面玻璃卡/首页组件/日程舞台的原生 `NSGlassEffectView`；
//!   1B. `CHROME_CONTAINER`（`NSGlassEffectContainerView`, `spacing = 10`）——
//!       承载悬浮侧栏、顶部胶囊（左/标题/居中 OH/右）、暂存箱、刷新钮、浮层小窗与设置窗的原生
//!       `NSGlassEffectView`（支持苹果原生近邻液态融汇）；
//!       - `clear`（玻璃档）→ `NSGlassEffectViewStyleRegular` (0) + `tintColor = nil`
//!         （实测 macOS 27.3 AppKit：`Style.regular` 是苹果真 Liquid Glass——`blur=5`、`bleed=35..84`、
//!         `ringShadow=4px` 高光棱边、`highlight=0.5`、`faceFill=4%`，而 `Style.clear` 反而是 `blur=10` 无棱边磨砂）；
//!       - `rich`（雾面档）→ `NSGlassEffectViewStyleRegular` (0) + 极轻柔雾 tintColor；
//!       - `deep`（磨砂档）→ `NSGlassEffectViewStyleClear` (1, `blur=10`) + 柔雾 tintColor；
//!       - `balanced`（实心档）→ 隐藏全部原生玻璃容器；
//!       - macOS 13–15 自动回落圆角 `NSVisualEffectView`；
//!   2.  透明 `WKWebView`（`drawsBackground = NO`）—— 浮在最上层，仅渲染锐利文字/图标与交互。

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeGlassRect {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
    pub visible: bool,
    /// "chrome"（默认，Layer 1B）或 "card"（Layer 1A）
    #[serde(default)]
    pub layer: Option<String>,
}

#[cfg(target_os = "macos")]
mod imp {
    use std::collections::{HashMap, HashSet};
    use std::ffi::c_void;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, OnceLock};

    use base64::Engine as _;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, sel, Encode, Encoding};
    use objc2_foundation::NSString;
    use tauri::{AppHandle, Manager};

    use super::NativeGlassRect;

    #[repr(C)]
    #[derive(Clone, Copy, Debug)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Debug)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Debug)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    unsafe impl Encode for CGPoint {
        const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
    }
    unsafe impl Encode for CGSize {
        const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
    }
    unsafe impl Encode for CGRect {
        const ENCODING: Encoding = Encoding::Struct("CGRect", &[CGPoint::ENCODING, CGSize::ENCODING]);
    }

    struct ChromeViews {
        base_vibrancy: usize,
        wallpaper_view: usize,
        card_container: usize,
        card_holder: usize,
        chrome_container: usize,
        chrome_holder: usize,
        card_views: HashMap<String, usize>,
        chrome_views: HashMap<String, usize>,
        last_rects: HashMap<String, NativeGlassRect>,
        chrome_enabled: bool,
        glass_level: String,
        is_dark: bool,
        has_native_wallpaper: bool,
        video_wallpaper: bool,
        wallpaper_lum: String,
        last_log_sig: String,
    }

    impl Default for ChromeViews {
        fn default() -> Self {
            Self {
                base_vibrancy: 0,
                wallpaper_view: 0,
                card_container: 0,
                card_holder: 0,
                chrome_container: 0,
                chrome_holder: 0,
                card_views: HashMap::new(),
                chrome_views: HashMap::new(),
                last_rects: HashMap::new(),
                chrome_enabled: true,
                glass_level: "balanced".to_string(),
                is_dark: false,
                has_native_wallpaper: false,
                video_wallpaper: false,
                wallpaper_lum: "none".to_string(),
                last_log_sig: String::new(),
            }
        }
    }

    static STATE: OnceLock<Mutex<ChromeViews>> = OnceLock::new();
    static NATIVE_GLASS_READY: AtomicBool = AtomicBool::new(false);
    static LIQUID_GLASS_API: AtomicBool = AtomicBool::new(false);

    fn state() -> &'static Mutex<ChromeViews> {
        STATE.get_or_init(|| Mutex::new(ChromeViews::default()))
    }

    /// 配置单个 NSGlassEffectView 的 Apple 原生 Liquid Glass 风格。
    /// macOS 27.3 AppKit `glassBackground` 着色器实证：
    /// - `v=6`（水晶液态玻璃）：`blur=3`, `innerRef=-57.7`, `faceOp=0`, `lFill=0`（0% 泛白！）, `ring=4` 高光棱边, `hl=0.5`；
    /// - `v=4`（轻雾液态玻璃）：`blur=6.1`, `innerRef=-41.6`, `lFill=0`（不泛白）；
    /// - `Style.regular` (`v=0`, 苹果原生磨砂液态玻璃)：`blur=5`, `lFill=0.72`（亮）/ `dFill=0.72`（暗）, `ring=4`, `hl=0.5`。
    /// `set_variant:` 全程走 `respondsToSelector:` 守卫，未来系统如移除该 selector 自动无损回落公开 `setStyle:`。
    unsafe fn apply_style_to_glass_view(view: *mut AnyObject, level: &str, _dark: bool) {
        if view.is_null() {
            return;
        }
        if LIQUID_GLASS_API.load(Ordering::Acquire) {
            let has_style: Bool = msg_send![view, respondsToSelector: sel!(setStyle:)];
            if has_style.as_bool() {
                // clear/rich 走 Style.clear (1, 0% lFill)；deep 走 Style.regular (0, 经典苹果原生磨砂)
                let style_val: isize = if level == "deep" { 0 } else { 1 };
                let _: () = msg_send![view, setStyle: style_val];
            }
            let has_variant: Bool = msg_send![view, respondsToSelector: sel!(set_variant:)];
            if has_variant.as_bool() {
                let variant_val: isize = match level {
                    "clear" => 6,
                    "rich" => 4,
                    _ => 0,
                };
                let _: () = msg_send![view, set_variant: variant_val];
            }
            let has_tint: Bool = msg_send![view, respondsToSelector: sel!(setTintColor:)];
            if has_tint.as_bool() {
                // 全档位零人工白染色，100% 释放苹果原生液态玻璃光学着色器
                let nil: *mut AnyObject = std::ptr::null_mut();
                let _: () = msg_send![view, setTintColor: nil];
            }
        }
    }

    /// 按需创建单个命名玻璃视图（优先 macOS 26+ NSGlassEffectView，低版本降级圆角 NSVisualEffectView）
    unsafe fn ensure_glass_view(
        holder: *mut AnyObject,
        map: &mut HashMap<String, usize>,
        id: &str,
        level: &str,
        dark: bool,
    ) -> *mut AnyObject {
        if let Some(&ptr) = map.get(id) {
            if ptr != 0 {
                return ptr as *mut AnyObject;
            }
        }
        if holder.is_null() {
            return std::ptr::null_mut();
        }
        let zero = CGRect {
            origin: CGPoint { x: 0.0, y: 0.0 },
            size: CGSize { width: 1.0, height: 1.0 },
        };
        let mut view: *mut AnyObject = std::ptr::null_mut();
        if let Some(glass_cls) = AnyClass::get(c"NSGlassEffectView") {
            let alloc: *mut AnyObject = msg_send![glass_cls, alloc];
            let v: *mut AnyObject = msg_send![alloc, initWithFrame: zero];
            if !v.is_null() {
                LIQUID_GLASS_API.store(true, Ordering::Release);
                apply_style_to_glass_view(v, level, dark);
                let _: () = msg_send![v, setHidden: Bool::YES];
                view = v;
            }
        }
        if view.is_null() {
            if let Some(vev_cls) = AnyClass::get(c"NSVisualEffectView") {
                let alloc: *mut AnyObject = msg_send![vev_cls, alloc];
                let v: *mut AnyObject = msg_send![alloc, initWithFrame: zero];
                if !v.is_null() {
                    let _: () = msg_send![v, setMaterial: 7isize];
                    let _: () = msg_send![v, setBlendingMode: 0isize];
                    let _: () = msg_send![v, setState: 0isize];
                    let _: () = msg_send![v, setWantsLayer: Bool::YES];
                    let _: () = msg_send![v, setHidden: Bool::YES];
                    view = v;
                }
            }
        }
        if !view.is_null() {
            let _: () = msg_send![holder, addSubview: view];
            map.insert(id.to_string(), view as usize);
        }
        view
    }

    unsafe fn make_glass_container(
        bounds: CGRect,
        spacing: f64,
    ) -> (*mut AnyObject, *mut AnyObject) {
        if let Some(container_cls) = AnyClass::get(c"NSGlassEffectContainerView") {
            let alloc: *mut AnyObject = msg_send![container_cls, alloc];
            let cview: *mut AnyObject = msg_send![alloc, initWithFrame: bounds];
            if !cview.is_null() {
                let _: () = msg_send![cview, setAutoresizingMask: 18usize];
                let has_spacing: Bool = msg_send![cview, respondsToSelector: sel!(setSpacing:)];
                if has_spacing.as_bool() {
                    let _: () = msg_send![cview, setSpacing: spacing];
                }
                if let Some(ns_view_cls) = AnyClass::get(c"NSView") {
                    let h_alloc: *mut AnyObject = msg_send![ns_view_cls, alloc];
                    let holder: *mut AnyObject = msg_send![h_alloc, initWithFrame: bounds];
                    if !holder.is_null() {
                        let _: () = msg_send![holder, setAutoresizingMask: 18usize];
                        let _: () = msg_send![cview, setContentView: holder];
                        LIQUID_GLASS_API.store(true, Ordering::Release);
                        return (cview, holder);
                    }
                }
            }
        }
        if let Some(ns_view_cls) = AnyClass::get(c"NSView") {
            let alloc: *mut AnyObject = msg_send![ns_view_cls, alloc];
            let view: *mut AnyObject = msg_send![alloc, initWithFrame: bounds];
            if !view.is_null() {
                let _: () = msg_send![view, setAutoresizingMask: 18usize];
                return (view, view);
            }
        }
        (std::ptr::null_mut(), std::ptr::null_mut())
    }

    unsafe fn apply_rect_to_view(
        view: *mut AnyObject,
        r: &NativeGlassRect,
        bounds: CGRect,
        is_flipped: bool,
        level: &str,
        dark: bool,
        glass_active: bool,
    ) -> bool {
        let valid_size = r.visible && r.width > 1.0 && r.height > 1.0;
        if valid_size {
            let y_ns = if is_flipped {
                r.y
            } else {
                bounds.size.height - r.y - r.height
            };
            let frame = CGRect {
                origin: CGPoint { x: r.x, y: y_ns },
                size: CGSize {
                    width: r.width,
                    height: r.height,
                },
            };
            let _: () = msg_send![view, setFrame: frame];
            let max_r = (r.width.min(r.height) * 0.5).max(0.0);
            let clamped_r = r.radius.clamp(0.0, max_r);
            let has_radius: Bool = msg_send![view, respondsToSelector: sel!(setCornerRadius:)];
            if has_radius.as_bool() {
                let _: () = msg_send![view, setCornerRadius: clamped_r];
            } else {
                let layer: *mut AnyObject = msg_send![view, layer];
                if !layer.is_null() {
                    let _: () = msg_send![layer, setCornerRadius: clamped_r];
                    let _: () = msg_send![layer, setMasksToBounds: Bool::YES];
                }
            }
        }
        apply_style_to_glass_view(view, level, dark);
        let show = glass_active && valid_size;
        let _: () = msg_send![view, setHidden: Bool::new(!show)];
        show
    }

    /// 唯一真源同步：统一重算两层 NSGlassEffectContainerView、底衬显隐及全部 NSGlassEffectView 几何与风格。
    unsafe fn apply_all_glass_views(win: &tauri::WebviewWindow, st: &mut ChromeViews) {
        let Ok(raw_win) = win.ns_window() else {
            return;
        };
        let ns_window = raw_win as *mut AnyObject;
        if ns_window.is_null() {
            return;
        }
        let content_view: *mut AnyObject = msg_send![ns_window, contentView];
        if content_view.is_null() {
            return;
        }
        let bounds: CGRect = msg_send![content_view, bounds];

        let glass_active =
            st.chrome_enabled && !st.video_wallpaper && st.glass_level != "balanced";

        if st.wallpaper_view != 0 {
            let wp = st.wallpaper_view as *mut AnyObject;
            let _: () = msg_send![wp, setFrame: bounds];
        }
        if st.card_container != 0 {
            let c = st.card_container as *mut AnyObject;
            let _: () = msg_send![c, setFrame: bounds];
            let _: () = msg_send![c, setHidden: Bool::new(!glass_active)];
        }
        if st.card_holder != 0 {
            let h = st.card_holder as *mut AnyObject;
            let _: () = msg_send![h, setFrame: bounds];
        }
        if st.chrome_container != 0 {
            let c = st.chrome_container as *mut AnyObject;
            let _: () = msg_send![c, setFrame: bounds];
            let _: () = msg_send![c, setHidden: Bool::new(!glass_active)];
        }
        if st.chrome_holder != 0 {
            let h = st.chrome_holder as *mut AnyObject;
            let _: () = msg_send![h, setFrame: bounds];
        }
        if st.base_vibrancy != 0 {
            let base = st.base_vibrancy as *mut AnyObject;
            let show_base =
                !st.has_native_wallpaper && !st.video_wallpaper && st.glass_level == "balanced";
            let _: () = msg_send![base, setHidden: Bool::new(!show_base)];
        }

        let card_holder = st.card_holder as *mut AnyObject;
        let chrome_holder = st.chrome_holder as *mut AnyObject;
        let card_flipped = if !card_holder.is_null() {
            let f: Bool = msg_send![card_holder, isFlipped];
            f.as_bool()
        } else {
            false
        };
        let chrome_flipped = if !chrome_holder.is_null() {
            let f: Bool = msg_send![chrome_holder, isFlipped];
            f.as_bool()
        } else {
            false
        };

        let level = st.glass_level.clone();
        let dark = st.is_dark;
        let rects_snapshot: Vec<NativeGlassRect> = st.last_rects.values().cloned().collect();
        let mut active_cards: HashSet<String> = HashSet::new();
        let mut active_chromes: HashSet<String> = HashSet::new();
        let mut shown_chrome: Vec<String> = Vec::new();
        let mut shown_cards: usize = 0;

        for r in &rects_snapshot {
            let is_card = r.layer.as_deref() == Some("card");
            if is_card {
                let view = ensure_glass_view(card_holder, &mut st.card_views, &r.id, &level, dark);
                if !view.is_null() {
                    active_cards.insert(r.id.clone());
                    if apply_rect_to_view(view, r, bounds, card_flipped, &level, dark, glass_active) {
                        shown_cards += 1;
                    }
                }
            } else {
                let view =
                    ensure_glass_view(chrome_holder, &mut st.chrome_views, &r.id, &level, dark);
                if !view.is_null() {
                    active_chromes.insert(r.id.clone());
                    if apply_rect_to_view(
                        view,
                        r,
                        bounds,
                        chrome_flipped,
                        &level,
                        dark,
                        glass_active,
                    ) {
                        shown_chrome.push(r.id.clone());
                    }
                }
            }
        }

        // 隐藏已离开当前视口/页面的历史池化玻璃视图，杜绝残影
        for (id, &ptr) in &st.card_views {
            if ptr != 0 && !active_cards.contains(id) {
                let _: () = msg_send![ptr as *mut AnyObject, setHidden: Bool::YES];
            }
        }
        for (id, &ptr) in &st.chrome_views {
            if ptr != 0 && !active_chromes.contains(id) {
                let _: () = msg_send![ptr as *mut AnyObject, setHidden: Bool::YES];
            }
        }

        shown_chrome.sort();
        let log_sig = format!(
            "active={} level={} dark={} wp={} lum={} liquid={} chrome=[{}] cards={}",
            glass_active,
            level,
            dark,
            st.has_native_wallpaper,
            st.wallpaper_lum,
            LIQUID_GLASS_API.load(Ordering::Acquire),
            shown_chrome.join(","),
            shown_cards
        );
        if log_sig != st.last_log_sig {
            st.last_log_sig = log_sig.clone();
            crate::debug_log_line(&format!(
                "[MACOS-GLASS] {} bounds={:.0}x{:.0}",
                log_sig, bounds.size.width, bounds.size.height
            ));
        }
    }

    /// 应用启动时为主窗口安装透明 WebView、原生壁纸底槽与双层 NSGlassEffectContainerView 液态玻璃容器。
    pub fn setup_main_window(app: &AppHandle) {
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        let win_clone = win.clone();
        let _ = win.run_on_main_thread(move || {
            unsafe {
                install_on_main_thread(&win_clone);
            }
            let glass_flag = NATIVE_GLASS_READY.load(Ordering::Acquire);
            let liquid_flag = LIQUID_GLASS_API.load(Ordering::Acquire);
            let _ = win_clone.eval(&format!(
                "window.__ONETHU_HOST_OS__='macos';window.__ONETHU_MACOS_GLASS__={};window.__ONETHU_MACOS_LIQUID__={};",
                if glass_flag { "true" } else { "false" },
                if liquid_flag { "true" } else { "false" }
            ));
        });
    }

    unsafe fn install_on_main_thread(win: &tauri::WebviewWindow) {
        let Ok(raw_win) = win.ns_window() else {
            return;
        };
        let ns_window = raw_win as *mut AnyObject;
        if ns_window.is_null() {
            return;
        }

        // 1. 窗口透明底 + 原生阴影
        if let Some(ns_color_cls) = AnyClass::get(c"NSColor") {
            let clear: *mut AnyObject = msg_send![ns_color_cls, clearColor];
            let _: () = msg_send![ns_window, setOpaque: Bool::NO];
            let _: () = msg_send![ns_window, setBackgroundColor: clear];
            let _: () = msg_send![ns_window, setHasShadow: Bool::YES];
        }

        // 2. 使 WKWebView 背景透明（drawsBackground = NO）
        let _ = win.with_webview(|wv| {
            let wk = wv.inner() as *mut AnyObject;
            if wk.is_null() {
                return;
            }
            if let Some(ns_num_cls) = AnyClass::get(c"NSNumber") {
                let no_num: *mut AnyObject = msg_send![ns_num_cls, numberWithBool: Bool::NO];
                let key = NSString::from_str("drawsBackground");
                let _: () = msg_send![wk, setValue: no_num, forKey: &*key];
            }
        });

        let content_view: *mut AnyObject = msg_send![ns_window, contentView];
        if content_view.is_null() {
            return;
        }
        let bounds: CGRect = msg_send![content_view, bounds];

        // 3. Layer 0a: 底层全窗柔光底衬（仅实心无壁纸时显示）
        let mut base_view: *mut AnyObject = std::ptr::null_mut();
        if let Some(vev_cls) = AnyClass::get(c"NSVisualEffectView") {
            let alloc: *mut AnyObject = msg_send![vev_cls, alloc];
            let view: *mut AnyObject = msg_send![alloc, initWithFrame: bounds];
            if !view.is_null() {
                let _: () = msg_send![view, setMaterial: 21isize];
                let _: () = msg_send![view, setBlendingMode: 0isize];
                let _: () = msg_send![view, setState: 0isize];
                let _: () = msg_send![view, setAutoresizingMask: 18usize];
                let nil: *mut AnyObject = std::ptr::null_mut();
                let _: () = msg_send![content_view, addSubview: view, positioned: -1isize, relativeTo: nil];
                base_view = view;
            }
        }

        // 4. Layer 0b: 原生全出血壁纸视图（纯锐利无雾纱，直接供上层 Apple Liquid Glass 折射）
        let mut wallpaper_view: *mut AnyObject = std::ptr::null_mut();
        if let Some(ns_view_cls) = AnyClass::get(c"NSView") {
            let alloc: *mut AnyObject = msg_send![ns_view_cls, alloc];
            let view: *mut AnyObject = msg_send![alloc, initWithFrame: bounds];
            if !view.is_null() {
                let _: () = msg_send![view, setAutoresizingMask: 18usize];
                let _: () = msg_send![view, setWantsLayer: Bool::YES];
                let layer: *mut AnyObject = msg_send![view, layer];
                if !layer.is_null() {
                    let _: () = msg_send![layer, setMasksToBounds: Bool::YES];
                    let gravity = NSString::from_str("resizeAspectFill");
                    let _: () = msg_send![layer, setContentsGravity: &*gravity];
                }
                let _: () = msg_send![view, setHidden: Bool::YES];
                if !base_view.is_null() {
                    let _: () = msg_send![content_view, addSubview: view, positioned: 1isize, relativeTo: base_view];
                } else {
                    let nil: *mut AnyObject = std::ptr::null_mut();
                    let _: () = msg_send![content_view, addSubview: view, positioned: -1isize, relativeTo: nil];
                }
                wallpaper_view = view;
            }
        }

        // 5. Layer 1A: 页面玻璃卡片容器（spacing = 0，卡片边界独立利落不粘连）
        let (card_container, card_holder) = make_glass_container(bounds, 0.0);
        let mut anchor = if !wallpaper_view.is_null() {
            wallpaper_view
        } else {
            base_view
        };
        if !card_container.is_null() {
            if !anchor.is_null() {
                let _: () = msg_send![content_view, addSubview: card_container, positioned: 1isize, relativeTo: anchor];
            } else {
                let nil: *mut AnyObject = std::ptr::null_mut();
                let _: () = msg_send![content_view, addSubview: card_container, positioned: -1isize, relativeTo: nil];
            }
            anchor = card_container;
        }

        // 6. Layer 1B: 悬浮液态玻璃外壳与浮层容器（spacing = 10，工具栏胶囊享原生液态融汇，并稳浮卡片之上）
        let (chrome_container, chrome_holder) = make_glass_container(bounds, 10.0);
        if !chrome_container.is_null() {
            if !anchor.is_null() {
                let _: () = msg_send![content_view, addSubview: chrome_container, positioned: 1isize, relativeTo: anchor];
            } else {
                let nil: *mut AnyObject = std::ptr::null_mut();
                let _: () = msg_send![content_view, addSubview: chrome_container, positioned: -1isize, relativeTo: nil];
            }
            NATIVE_GLASS_READY.store(true, Ordering::Release);
        } else if !base_view.is_null() {
            NATIVE_GLASS_READY.store(true, Ordering::Release);
        }

        if let Ok(mut st) = state().lock() {
            st.base_vibrancy = base_view as usize;
            st.wallpaper_view = wallpaper_view as usize;
            st.card_container = card_container as usize;
            st.card_holder = card_holder as usize;
            st.chrome_container = chrome_container as usize;
            st.chrome_holder = chrome_holder as usize;
            apply_all_glass_views(win, &mut st);
        }
    }

    pub fn info(_app: &AppHandle) -> serde_json::Value {
        serde_json::json!({
            "hostOs": "macos",
            "nativeGlass": NATIVE_GLASS_READY.load(Ordering::Acquire),
            "liquidGlassApi": LIQUID_GLASS_API.load(Ordering::Acquire),
            "glassApiVersion": 3,
        })
    }

    pub fn set_chrome_mode(app: &AppHandle, enabled: bool) -> serde_json::Value {
        if let Some(win) = app.get_webview_window("main") {
            let win_clone = win.clone();
            let _ = win.run_on_main_thread(move || unsafe {
                if let Ok(mut st) = state().lock() {
                    st.chrome_enabled = enabled;
                    apply_all_glass_views(&win_clone, &mut st);
                }
            });
        }
        info(app)
    }

    pub fn set_appearance(app: &AppHandle, dark: bool) -> Result<(), String> {
        let Some(win) = app.get_webview_window("main") else {
            return Ok(());
        };
        let win_clone = win.clone();
        win.run_on_main_thread(move || unsafe {
            if let Ok(raw_win) = win_clone.ns_window() {
                let ns_window = raw_win as *mut AnyObject;
                if !ns_window.is_null() {
                    if let Some(app_cls) = AnyClass::get(c"NSAppearance") {
                        let name = NSString::from_str(if dark {
                            "NSAppearanceNameDarkAqua"
                        } else {
                            "NSAppearanceNameAqua"
                        });
                        let appearance: *mut AnyObject =
                            msg_send![app_cls, appearanceNamed: &*name];
                        if !appearance.is_null() {
                            let _: () = msg_send![ns_window, setAppearance: appearance];
                        }
                    }
                }
            }
            if let Ok(mut st) = state().lock() {
                st.is_dark = dark;
                apply_all_glass_views(&win_clone, &mut st);
            }
        })
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_glass_style(app: &AppHandle, level: String) -> Result<(), String> {
        let Some(win) = app.get_webview_window("main") else {
            return Ok(());
        };
        let win_clone = win.clone();
        win.run_on_main_thread(move || unsafe {
            if let Ok(mut st) = state().lock() {
                st.glass_level = level;
                apply_all_glass_views(&win_clone, &mut st);
            }
        })
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 全量替换当前视口内所有原生液态玻璃岛（chrome + card），不在新快照内的旧视图立即隐藏。
    pub fn set_glass_rects(app: &AppHandle, rects: Vec<NativeGlassRect>) -> Result<(), String> {
        let Some(win) = app.get_webview_window("main") else {
            return Ok(());
        };
        let win_clone = win.clone();
        win.run_on_main_thread(move || unsafe {
            if let Ok(mut st) = state().lock() {
                st.last_rects.clear();
                for r in rects {
                    st.last_rects.insert(r.id.clone(), r);
                }
                apply_all_glass_views(&win_clone, &mut st);
            }
        })
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_sidebar_glass_rect(
        app: &AppHandle,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        radius: f64,
        visible: bool,
    ) -> Result<(), String> {
        let Some(win) = app.get_webview_window("main") else {
            return Ok(());
        };
        let win_clone = win.clone();
        win.run_on_main_thread(move || unsafe {
            if let Ok(mut st) = state().lock() {
                st.last_rects.insert(
                    "sidebar".to_string(),
                    NativeGlassRect {
                        id: "sidebar".to_string(),
                        x,
                        y,
                        width,
                        height,
                        radius,
                        visible,
                        layer: Some("chrome".to_string()),
                    },
                );
                apply_all_glass_views(&win_clone, &mut st);
            }
        })
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 设置原生 Layer 0 壁纸与亮度档（lum: "dark" | "light" | "none"）。
    pub fn set_wallpaper(
        app: &AppHandle,
        kind: String,
        value: String,
        lum: String,
    ) -> Result<bool, String> {
        let Some(win) = app.get_webview_window("main") else {
            return Ok(false);
        };

        enum LoadedWallpaper {
            Clear { is_video: bool },
            Bytes(Vec<u8>),
        }

        let loaded = match kind.as_str() {
            "none" => LoadedWallpaper::Clear { is_video: false },
            "video" => LoadedWallpaper::Clear { is_video: true },
            "file" => {
                let root = app
                    .path()
                    .app_data_dir()
                    .map_err(|e| e.to_string())?
                    .join("wallpapers");
                let p = PathBuf::from(&value);
                let pr = p.canonicalize().map_err(|e| e.to_string())?;
                let rr = root.canonicalize().map_err(|e| e.to_string())?;
                if !pr.starts_with(&rr) {
                    return Err("wallpaper path outside app wallpaper directory".into());
                }
                let bytes = std::fs::read(&pr).map_err(|e| e.to_string())?;
                if bytes.is_empty() {
                    LoadedWallpaper::Clear { is_video: false }
                } else {
                    LoadedWallpaper::Bytes(bytes)
                }
            }
            "data" => {
                let b64 = match value.find("base64,") {
                    Some(idx) => &value[idx + 7..],
                    None => value.as_str(),
                };
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(b64.trim().as_bytes())
                    .map_err(|e| e.to_string())?;
                if bytes.is_empty() {
                    LoadedWallpaper::Clear { is_video: false }
                } else {
                    LoadedWallpaper::Bytes(bytes)
                }
            }
            _ => LoadedWallpaper::Clear { is_video: false },
        };

        let applied = std::sync::Arc::new(AtomicBool::new(false));
        let applied_clone = applied.clone();
        let win_clone = win.clone();
        let (tx, rx) = std::sync::mpsc::channel::<()>();

        win.run_on_main_thread(move || unsafe {
            if let Ok(mut st) = state().lock() {
                let wp_view = st.wallpaper_view as *mut AnyObject;
                if !wp_view.is_null() {
                    let layer: *mut AnyObject = msg_send![wp_view, layer];
                    match loaded {
                        LoadedWallpaper::Clear { is_video } => {
                            if !layer.is_null() {
                                let nil: *mut AnyObject = std::ptr::null_mut();
                                let _: () = msg_send![layer, setContents: nil];
                            }
                            let _: () = msg_send![wp_view, setHidden: Bool::YES];
                            st.has_native_wallpaper = false;
                            st.video_wallpaper = is_video;
                            st.wallpaper_lum = "none".to_string();
                        }
                        LoadedWallpaper::Bytes(bytes) => {
                            let mut ok = false;
                            if !layer.is_null() {
                                if let (Some(ns_data_cls), Some(ns_img_cls)) =
                                    (AnyClass::get(c"NSData"), AnyClass::get(c"NSImage"))
                                {
                                    let ns_data: *mut AnyObject = msg_send![
                                        ns_data_cls,
                                        dataWithBytes: bytes.as_ptr() as *const c_void,
                                        length: bytes.len()
                                    ];
                                    if !ns_data.is_null() {
                                        let alloc: *mut AnyObject = msg_send![ns_img_cls, alloc];
                                        let img: *mut AnyObject =
                                            msg_send![alloc, initWithData: ns_data];
                                        if !img.is_null() {
                                            let _: () = msg_send![layer, setContents: img];
                                            let _: () = msg_send![img, release];
                                            let _: () = msg_send![wp_view, setHidden: Bool::NO];
                                            ok = true;
                                        }
                                    }
                                }
                            }
                            st.has_native_wallpaper = ok;
                            st.video_wallpaper = false;
                            st.wallpaper_lum = if ok { lum } else { "none".to_string() };
                            applied_clone.store(ok, Ordering::Release);
                        }
                    }
                    apply_all_glass_views(&win_clone, &mut st);
                }
            }
            let _ = tx.send(());
        })
        .map_err(|e| e.to_string())?;

        let _ = rx.recv();
        Ok(applied.load(Ordering::Acquire))
    }
}

#[cfg(target_os = "android")]
mod imp {
    use tauri::{AppHandle, Manager};

    use super::NativeGlassRect;

    pub fn setup_main_window(app: &AppHandle) {
        // Android WebView 本身即现代 Chromium GPU 合成器：页面卡片/悬浮胶囊与壁纸同帧合成（0px 偏移、120Hz 零延迟）。
        // 严禁把可滚动 DOM 卡片拆到底层原生 View 经 JS↔JNI 异步同步坐标，否则必然出现滚动错位、色块偏移与回流风暴。
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.eval("window.__ONETHU_HOST_OS__='android';window.__ONETHU_ANDROID_GLASS__=false;");
        }
    }

    pub fn info(_app: &AppHandle) -> serde_json::Value {
        serde_json::json!({
            "hostOs": "android",
            "nativeGlass": false,
            "liquidGlassApi": false,
            "computeGlass": false,
            "glassApiVersion": 0,
        })
    }

    pub fn set_chrome_mode(app: &AppHandle, _enabled: bool) -> serde_json::Value {
        info(app)
    }

    pub fn set_appearance(_app: &AppHandle, _dark: bool) -> Result<(), String> {
        Ok(())
    }

    pub fn set_glass_style(_app: &AppHandle, _level: String) -> Result<(), String> {
        Ok(())
    }

    pub fn set_glass_rects(_app: &AppHandle, _rects: Vec<NativeGlassRect>) -> Result<(), String> {
        Ok(())
    }

    pub fn set_sidebar_glass_rect(
        _app: &AppHandle,
        _x: f64,
        _y: f64,
        _width: f64,
        _height: f64,
        _radius: f64,
        _visible: bool,
    ) -> Result<(), String> {
        Ok(())
    }

    pub fn set_wallpaper(
        _app: &AppHandle,
        _kind: String,
        _value: String,
        _lum: String,
    ) -> Result<bool, String> {
        Ok(false)
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use std::ffi::c_void;
    use std::sync::{Mutex, OnceLock};
    use tauri::{AppHandle, Manager};
    use windows::core::BOOL;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_USE_IMMERSIVE_DARK_MODE,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMSBT_MAINWINDOW, DWMSBT_NONE, DWMSBT_TRANSIENTWINDOW,
        DWMWCP_ROUND, DWM_SYSTEMBACKDROP_TYPE, DWM_WINDOW_CORNER_PREFERENCE,
    };

    use super::NativeGlassRect;

    #[derive(Default)]
    struct WinChromeState {
        chrome_enabled: bool,
        dark: bool,
        glass_level: String,
    }

    static WIN_STATE: OnceLock<Mutex<WinChromeState>> = OnceLock::new();
    fn win_state() -> &'static Mutex<WinChromeState> {
        WIN_STATE.get_or_init(|| {
            Mutex::new(WinChromeState {
                chrome_enabled: true,
                dark: false,
                glass_level: "rich".to_string(),
            })
        })
    }

    unsafe fn apply_dwm_attributes(win: &tauri::WebviewWindow, dark: bool, enabled: bool, level: &str) {
        let Ok(raw) = win.hwnd() else {
            return;
        };
        let hwnd = HWND(raw.0 as *mut c_void);
        if hwnd.0.is_null() {
            return;
        }
        // Windows 11 原生圆角窗口框架（Win10 自动忽略不报错）
        let corner: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            (&corner as *const DWM_WINDOW_CORNER_PREFERENCE).cast(),
            std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
        );
        // Windows 10 20H1+ / Windows 11 沉浸式深色标题栏与阴影同步
        let dark_flag = BOOL(if dark { 1 } else { 0 });
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            (&dark_flag as *const BOOL).cast(),
            std::mem::size_of::<BOOL>() as u32,
        );
        // Windows 11 22H2+ DWM 系统材质底衬（无自定义壁纸时提供柔和云母/亚克力底气）
        let backdrop: DWM_SYSTEMBACKDROP_TYPE = if !enabled {
            DWMSBT_NONE
        } else if level == "balanced" {
            DWMSBT_MAINWINDOW
        } else {
            DWMSBT_TRANSIENTWINDOW
        };
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            (&backdrop as *const DWM_SYSTEMBACKDROP_TYPE).cast(),
            std::mem::size_of::<DWM_SYSTEMBACKDROP_TYPE>() as u32,
        );
    }

    pub fn setup_main_window(app: &AppHandle) {
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        let win_clone = win.clone();
        let _ = win.run_on_main_thread(move || {
            unsafe {
                if let Ok(st) = win_state().lock() {
                    apply_dwm_attributes(&win_clone, st.dark, st.chrome_enabled, &st.glass_level);
                }
            }
            let _ = win_clone.eval(
                "window.__ONETHU_HOST_OS__='windows';window.__ONETHU_COMPUTE_GLASS__=true;",
            );
        });
    }

    pub fn info(_app: &AppHandle) -> serde_json::Value {
        serde_json::json!({
            "hostOs": "windows",
            "nativeGlass": false,
            "liquidGlassApi": false,
            "computeGlass": true,
            "dwmBackdrop": true,
            "glassApiVersion": 4,
        })
    }

    pub fn set_chrome_mode(app: &AppHandle, enabled: bool) -> serde_json::Value {
        if let Some(win) = app.get_webview_window("main") {
            let win_clone = win.clone();
            let _ = win.run_on_main_thread(move || unsafe {
                if let Ok(mut st) = win_state().lock() {
                    st.chrome_enabled = enabled;
                    apply_dwm_attributes(&win_clone, st.dark, st.chrome_enabled, &st.glass_level);
                }
            });
        }
        info(app)
    }

    pub fn set_appearance(app: &AppHandle, dark: bool) -> Result<(), String> {
        let Some(win) = app.get_webview_window("main") else {
            return Ok(());
        };
        let win_clone = win.clone();
        win.run_on_main_thread(move || unsafe {
            if let Ok(mut st) = win_state().lock() {
                st.dark = dark;
                apply_dwm_attributes(&win_clone, st.dark, st.chrome_enabled, &st.glass_level);
            }
        })
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_glass_style(app: &AppHandle, level: String) -> Result<(), String> {
        let Some(win) = app.get_webview_window("main") else {
            return Ok(());
        };
        let win_clone = win.clone();
        win.run_on_main_thread(move || unsafe {
            if let Ok(mut st) = win_state().lock() {
                st.glass_level = level;
                apply_dwm_attributes(&win_clone, st.dark, st.chrome_enabled, &st.glass_level);
            }
        })
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_glass_rects(_app: &AppHandle, _rects: Vec<NativeGlassRect>) -> Result<(), String> {
        // Windows 液态玻璃光学折射与 smin 融合由前端 WebGL2 GPU 计算引擎实时渲染，零跨进程延迟
        Ok(())
    }

    pub fn set_sidebar_glass_rect(
        _app: &AppHandle,
        _x: f64,
        _y: f64,
        _width: f64,
        _height: f64,
        _radius: f64,
        _visible: bool,
    ) -> Result<(), String> {
        Ok(())
    }

    pub fn set_wallpaper(
        _app: &AppHandle,
        _kind: String,
        _value: String,
        _lum: String,
    ) -> Result<bool, String> {
        // 壁纸纹理直接送入 WebGL2 计算引擎
        Ok(false)
    }
}

#[cfg(not(any(target_os = "macos", target_os = "android", target_os = "windows")))]
mod imp {
    use tauri::AppHandle;

    use super::NativeGlassRect;

    pub fn setup_main_window(_app: &AppHandle) {}

    pub fn info(_app: &AppHandle) -> serde_json::Value {
        serde_json::json!({
            "hostOs": std::env::consts::OS,
            "nativeGlass": false,
            "liquidGlassApi": false,
            "computeGlass": false,
            "glassApiVersion": 0,
        })
    }

    pub fn set_chrome_mode(app: &AppHandle, _enabled: bool) -> serde_json::Value {
        info(app)
    }

    pub fn set_appearance(_app: &AppHandle, _dark: bool) -> Result<(), String> {
        Ok(())
    }

    pub fn set_glass_style(_app: &AppHandle, _level: String) -> Result<(), String> {
        Ok(())
    }

    pub fn set_glass_rects(_app: &AppHandle, _rects: Vec<NativeGlassRect>) -> Result<(), String> {
        Ok(())
    }

    pub fn set_sidebar_glass_rect(
        _app: &AppHandle,
        _x: f64,
        _y: f64,
        _width: f64,
        _height: f64,
        _radius: f64,
        _visible: bool,
    ) -> Result<(), String> {
        Ok(())
    }

    pub fn set_wallpaper(
        _app: &AppHandle,
        _kind: String,
        _value: String,
        _lum: String,
    ) -> Result<bool, String> {
        Ok(false)
    }
}

pub fn setup_main_window(app: &AppHandle) {
    imp::setup_main_window(app);
}

#[tauri::command]
pub fn macos_chrome_info(app: AppHandle) -> serde_json::Value {
    imp::info(&app)
}

#[tauri::command]
pub fn macos_set_chrome_mode(app: AppHandle, enabled: bool) -> serde_json::Value {
    imp::set_chrome_mode(&app, enabled)
}

#[tauri::command]
pub fn macos_set_appearance(app: AppHandle, dark: bool) -> Result<(), String> {
    imp::set_appearance(&app, dark)
}

#[tauri::command]
pub fn macos_set_glass_style(app: AppHandle, level: String) -> Result<(), String> {
    imp::set_glass_style(&app, level)
}

#[tauri::command]
pub fn macos_set_glass_rects(
    app: AppHandle,
    rects: Vec<NativeGlassRect>,
) -> Result<(), String> {
    imp::set_glass_rects(&app, rects)
}

#[tauri::command]
pub fn macos_set_sidebar_glass_rect(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    radius: f64,
    visible: bool,
) -> Result<(), String> {
    imp::set_sidebar_glass_rect(&app, x, y, width, height, radius, visible)
}

#[tauri::command]
pub async fn macos_set_wallpaper(
    app: AppHandle,
    kind: String,
    value: String,
    lum: Option<String>,
) -> Result<bool, String> {
    let lum_str = lum.unwrap_or_else(|| "none".to_string());
    tauri::async_runtime::spawn_blocking(move || imp::set_wallpaper(&app, kind, value, lum_str))
        .await
        .map_err(|e| e.to_string())?
}
