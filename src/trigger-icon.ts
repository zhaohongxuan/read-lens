// 选区旁的小「分析」图标按钮。
//
// 设计意图(沿用参考项目验证过的体感):**选中是刻意动作,但不在选中瞬间弹大卡**。
// 先浮一颗小图标,用户点了才打开浮卡——避免选个词就被一大块内容打断阅读。

export interface TriggerIconCallbacks {
	/** 点了图标:把选区信息交给上层去开浮卡。 */
	onActivate: (ev: MouseEvent) => void;
}

export class TriggerIcon {
	private el: HTMLElement | null = null;
	/** 当前是否显示;false 表示没有选区或已收起。 */
	visible = false;

	constructor(private cb: TriggerIconCallbacks) {}

	/** 在给定矩形的右下角附近显示图标。rect 是选区包围盒。 */
	show(rect: DOMRect): void {
		if (!this.el) this.el = this.create();
		// 挂到当前活动窗口(弹出窗口里选词也能显示)
		if (!this.el.isConnected || this.el.doc !== activeDocument) activeDocument.body.appendChild(this.el);

		// 贴着选区右下方,留 4px。坐标按视口算(fixed 定位)。
		const x = Math.min(rect.right + 4, window.innerWidth - 32);
		const y = Math.min(rect.bottom + 4, window.innerHeight - 32);
		this.el.setCssProps({
			"--read-lens-left": `${Math.max(4, x)}px`,
			"--read-lens-top": `${Math.max(4, y)}px`,
		});
		this.el.addClass("read-lens-trigger--visible");
		this.visible = true;
	}

	hide(): void {
		if (this.el) this.el.removeClass("read-lens-trigger--visible");
		this.visible = false;
	}

	destroy(): void {
		this.el?.remove();
		this.el = null;
		this.visible = false;
	}

	private create(): HTMLElement {
		const btn = createDiv();
		btn.className = "read-lens-trigger";
		btn.setAttribute("aria-label", "分析选中内容");
		appendSvg(btn, LENS_SVG);
		// 用 mousedown 预捕获,防止点击时选区被清空/失焦
		btn.addEventListener("mousedown", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
		});
		btn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			this.cb.onActivate(ev);
		});
		return btn;
	}
}

const LENS_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none"
	stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
	<circle cx="11" cy="11" r="7"></circle>
	<line x1="21" y1="21" x2="16.65" y2="16.65"></line>
</svg>`.trim();

/** 把本文件内的常量 SVG 安全地变成节点(不使用 innerHTML 赋值给元素)。 */
function appendSvg(container: HTMLElement, svgSource: string): void {
	// 用 DOMParser 解析本文件内的常量 SVG(不接触用户数据),不走 innerHTML
	const parsed = new DOMParser().parseFromString(svgSource, "image/svg+xml").documentElement;
	if (parsed.nodeName.toLowerCase() !== "svg") return;
	container.appendChild(container.doc.importNode(parsed, true));
}
