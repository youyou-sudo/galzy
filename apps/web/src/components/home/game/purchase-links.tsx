import { Button } from "@web/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@web/components/ui/dropdown-menu";
import { cn } from "@web/lib/utils";
import { ExternalLink, ShoppingCart, TicketPercent } from "lucide-react";

/**
 * 「正版购买」入口。
 *
 * 数据来自 kungal 的 refs 锚点（dlsite / steam / dmm / getchu / 官方站点 …），
 * 由 API 归一化成 `{ source, label, url }[]` 随作品详情一起下发。没有可用链接
 * （字段缺失或空数组）时整个入口不渲染——下载按钮独自占满那一行。
 *
 * 这里只做展示层的兜底：任何非 http 开头的 url 都丢掉，避免渲染出站内相对路径或
 * `javascript:` 这类地址；过滤后为空同样隐藏。
 *
 * 触发按钮是购物车图标按钮（无文字，`title`/`aria-label` 给可达性名称），
 * 展开后菜单顶部有一行「正版购买」分组标题，第一项是固定的「优惠劵领取」，
 * 其下逐项列出商店，每项链接前带该网站自己的图标（见 SITE_ICONS）。
 */

/** 一条商店 / 官方页面链接（与 API 下发的字段一致，本地声明避免跨包依赖） */
export type StoreLink = { source: string; label: string; url: string };

/**
 * 优惠劵领取：DLsite 的 KOL 推广链接，固定不变，不随作品下发。
 *
 * 排在「正版购买」菜单的第一项（商店链接之前），用票券图标 + 粉色文字与普通商店项区分；
 * 粉色取 light 的 pink-600 / dark 的 pink-400，两套主题在各自底色上都够对比度。
 */
export const COUPON_LINK: StoreLink = {
	source: "coupon",
	label: "优惠劵领取",
	url: "https://cn.dlsite-coupon.com/kol_galzy/?utm_source=indep_y&utm_content=cppg_kol_galzy&cpid=b53d53af-7a1b-4005-8665-7b2ebb1308b5&oid=a2920388-5f93-4ac1-9116-34eae2368084",
};

/**
 * 商店官方图标（favicon）。
 *
 * 图标文件下载到本地 `apps/web/public/icons/` 直接引用，不走外部服务：
 * DLsite 给的是 JPG，其余三家是 PNG（大小不一，展示时统一约束为 16×16）。
 * key 与 API 归一化出的 `source` 一致；无匹配时不渲染图标，只渲染文字。
 * official_site / web 的域名不固定（库里目前也没有），不出图标。
 */
const SITE_ICONS: Record<string, string> = {
	dlsite: "/public/icons/dlsite.jpg",
	steam: "/public/icons/steam.png",
	dmm: "/public/icons/dmm.png",
	getchu: "/public/icons/getchu.png",
};

/** 商店图标：加载失败（断网/被墙/无图标）时把自身隐藏，不留破图。 */
function SiteIcon({ source }: { source: string }) {
	const src = SITE_ICONS[source];
	if (!src) return null;
	return (
		<img
			src={src}
			alt=""
			aria-hidden="true"
			width={16}
			height={16}
			loading="lazy"
			className="shrink-0 rounded-[4px]"
			onError={(event) => {
				event.currentTarget.style.display = "none";
			}}
		/>
	);
}

export function PurchaseLinks({
	links,
	className,
}: {
	links?: StoreLink[] | null;
	className?: string;
}) {
	// 只保留 http 开头的绝对地址（含 https）
	const usable = (links ?? []).filter(
		(link) => typeof link?.url === "string" && link.url.startsWith("http"),
	);
	if (usable.length === 0) return null;

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						type="button"
						variant="outline"
						aria-label="正版购买"
						title="在正版商店购买"
						className={cn("flex-1 min-w-0", className)}
					/>
				}
			>
				<ShoppingCart aria-hidden="true" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-33">
				<DropdownMenuGroup>
					{/* 菜单顶部的分组标题：告诉用户下面这些链接是什么 */}
					<DropdownMenuLabel>正版购买</DropdownMenuLabel>
					<DropdownMenuSeparator />
					{/* 优惠劵领取：固定推广入口，排在商店链接之前，粉色 + 票券图标做区分。
					    颜色带 ! 是因为 DropdownMenuItem 的 focus:**:text-accent-foreground
					    会在悬停/键盘聚焦时盖掉后代元素的文字色。 */}
					<DropdownMenuItem
						className="text-pink-600! dark:text-pink-400!"
						render={(props) => (
							<a
								{...props}
								href={COUPON_LINK.url}
								target="_blank"
								rel="noopener noreferrer"
							/>
						)}
					>
						<TicketPercent
							aria-hidden="true"
							className="size-4 text-pink-600! dark:text-pink-400!"
						/>
						<span className="min-w-0 flex-1 truncate">{COUPON_LINK.label}</span>
						<ExternalLink
							className="ml-auto size-3.5 opacity-60"
							aria-hidden="true"
						/>
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					{usable.map((link) => (
						<DropdownMenuItem
							key={link.url}
							render={(props) => (
								<a
									{...props}
									href={link.url}
									target="_blank"
									rel="noopener noreferrer"
								/>
							)}
						>
							<SiteIcon source={link.source} />
							<span className="min-w-0 flex-1 truncate">
								{link.label || link.source}
							</span>
							<ExternalLink
								className="ml-auto size-3.5 opacity-60"
								aria-hidden="true"
							/>
						</DropdownMenuItem>
					))}
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
