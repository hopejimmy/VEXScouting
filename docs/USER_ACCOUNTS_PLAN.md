# 用户账号与使用分析：实施计划

> 状态：草案，待确认（2026-12-11）
> 前提（按上次讨论的推荐，可改）：
> - 登录方式：在现有系统上自己加 Google 登录 + 邮件登录链接，不用第三方托管
> - 第 1 步之后先做个人功能（笔记、提醒），战队空间往后放
> - 年龄：13 岁以上自己注册；小队员以后由教练在战队空间里添加

## 1. 目标与原则

- **浏览永远不需要登录。** 搜索、队伍页、排名、比赛页保持公开，便于分享和被搜索引擎收录。
- **登录换功能。** 收藏和对比跨设备同步、侦察笔记、关注提醒，以后的付费功能也建立在账号上。
- **不自己管密码。** 普通用户只用 Google 或邮件链接登录；只有管理员保留密码登录。
- **先能看到数据，再改产品。** 使用分析先上线，记录现在的基线，之后才能判断登录功能的效果。
- **少收集。** 账号只存邮箱和显示名；匿名访客不存 IP，也不放跟踪 cookie。

## 2. 现状（2026-12-11 看代码和生产库）

| 方面 | 现在 |
|---|---|
| 账号 | users / roles / permissions 表已有；角色有 admin 和 guest（guest 没用上）；生产上只有 1 个管理员账号 |
| 注册 | 没有自助注册，只能管理员在后台建 |
| 登录 | 用户名 + 密码，签发 JWT（7 天），前端存 `localStorage` |
| 退出 | 只在前端删 token，服务器端无法让 token 失效 |
| 收藏 / 对比 | 存浏览器 `localStorage`，换设备就没了 |
| 使用统计 | 完全没有：不知道每天多少人来、看什么、从哪来 |
| 域名 | 前端 vexscouting.ca（Vercel），后端 *.up.railway.app（不同域名） |

**开放注册前必须修的安全问题：**
1. **CORS 太宽：** `origin.includes('.vercel.app')` 让任何人在 Vercel 上的网站都能带凭证调我们的接口；`includes('vexscouting.ca')` 也会放行 `vexscouting.ca.evil.com`。现在用的是 Bearer token，影响有限；改成 cookie 登录后就是真漏洞。
2. **token 放在 localStorage：** 一旦页面有 XSS，token 会被偷走。开放注册后用户多了，应该改成 httpOnly cookie。
3. **没有服务端会话：** 封禁用户或用户点"退出所有设备"都无法立即生效。

## 3. 账号设计

### 3.1 数据表

```sql
-- 现有 users 表加列
ALTER TABLE users
  ADD COLUMN display_name TEXT,
  ADD COLUMN email_verified_at TIMESTAMPTZ,
  ADD COLUMN age_confirmed_at TIMESTAMPTZ,      -- 勾选“我已满 13 岁”的时间
  ADD COLUMN deleted_at TIMESTAMPTZ,            -- 删除账号：先软删，30 天后清除
  ALTER COLUMN username DROP NOT NULL,          -- 普通用户没有用户名
  ALTER COLUMN password_hash DROP NOT NULL;     -- 普通用户没有密码

-- 登录方式（一个账号可以同时绑 Google 和邮件）
CREATE TABLE user_identities (
  provider TEXT NOT NULL,          -- 'google' | 'email'
  subject TEXT NOT NULL,           -- Google 的 sub，或小写邮箱
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (provider, subject));

-- 邮件登录链接：只存哈希，15 分钟有效，只能用一次
CREATE TABLE login_tokens (
  token_hash TEXT PRIMARY KEY, email TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT now());

-- 服务端会话：退出、封禁立即生效
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,             -- 随机 32 字节，cookie 里只放它
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(), last_seen_at TIMESTAMPTZ DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ, user_agent TEXT);

-- 同步的收藏和对比
CREATE TABLE user_favorites (user_id INT REFERENCES users(id) ON DELETE CASCADE,
  team_number TEXT, match_type TEXT, created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (user_id, team_number, match_type));
CREATE TABLE user_compare (user_id INT REFERENCES users(id) ON DELETE CASCADE,
  team_number TEXT, match_type TEXT, position INT, PRIMARY KEY (user_id, team_number, match_type));
```

新增角色 `user`（普通注册用户）。没用上的 `guest` 角色保留不动。

### 3.2 登录流程

- **Google：** 前端用 Google Identity Services 按钮，拿到 ID token 后发给后端 `POST /api/auth/google`。后端用 `google-auth-library` 校验签名、audience 和邮箱已验证，再按 `sub` 找账号或新建。只要 `openid email profile` 三个基本权限。
- **邮件链接：** `POST /api/auth/email/start` 发一封带链接的邮件（Resend）。用户点链接后，前端调 `POST /api/auth/email/verify`，校验通过就登录。
  - 同一个邮箱每小时最多发 5 封，同一个 IP 每小时最多 20 封。
  - 不管邮箱存不存在都回复“已发送”，防止被用来探测谁注册过。
- **第一次登录：** 要求勾选“我已满 13 岁，同意服务条款和隐私政策”，然后填显示名（默认取邮箱 @ 前面的部分）。
- **管理员：** 保留用户名 + 密码登录，改用同一套 cookie 会话。之后可以考虑给管理员加两步验证（不在这次范围内）。
- **账号合并：** 同一个邮箱先用邮件登录、后用 Google 登录（Google 邮箱已验证），会自动合并成一个账号。

### 3.3 会话

- 后端加一个自定义域名 `api.vexscouting.ca`（指向 Railway），和前端同属 vexscouting.ca，cookie 就是同站的，Safari 不会拦截。
- cookie 设置：`sid`，`HttpOnly; Secure; SameSite=Lax; Domain=.vexscouting.ca`，30 天滑动过期（每次使用时顺延）。
- 写操作（POST/PUT/DELETE）再校验 `Origin` 头，必须是白名单里的地址，防跨站请求伪造（CSRF）。
- CORS 改成精确匹配：`https://vexscouting.ca`、`https://www.vexscouting.ca`，以及本项目自己的 Vercel 预览域名（按项目名前缀匹配，不再放行所有 `*.vercel.app`）。
- `requireRole('admin')` 改成按会话从数据库读取当前角色。角色被降级会立即生效，不用等 token 过期。
- 过渡期：Bearer token 保留一个版本，等前端全部切到 cookie 后再删掉。

### 3.4 收藏和对比同步

- 已登录：读写都走服务器（`GET/PUT /api/me/favorites`、`/api/me/compare`）。
- 第一次登录时，把本机 localStorage 里已有的收藏合并上去，然后清空本地。
- 没登录：保持现在的本机存储，页面上加一行提示：“登录后可在所有设备上同步”。

### 3.5 隐私与未成年人

- 新增“隐私政策”和“服务条款”两个页面。初稿我来写，**需要你过目，最好请懂行的人看一下（我写的不是法律意见）**。
- “我的账号”页面：修改显示名、查看已绑定的登录方式、退出所有设备、导出我的数据（JSON）、删除账号。
- 删除账号：立即退出所有会话并隐藏数据，30 天后彻底清除（有定时任务）。
- 不收集年龄、学校、电话等信息。13 岁以下的小队员以后通过战队空间由教练添加，只填昵称。

## 4. 使用分析模块（管理台 → Usage）

### 4.1 怎么收集

- **只存在我们自己的数据库里**，不接 Google Analytics 之类的第三方。数据不出站，也不需要 cookie 同意弹窗。
- 前端每次切换页面、每次关键操作时，发一个很小的事件到后端：`POST /api/t`（用 `navigator.sendBeacon`，不影响页面速度）。
- **匿名访客的识别：** 后端算 `访客哈希 = SHA256(当天随机盐 + IP + User-Agent)`。
  - 盐每天换一次，旧盐直接删掉。
  - 能数出“今天有多少不同访客”，但无法跨天追踪同一个匿名访客，也不存 IP。这是 Plausible 等注重隐私的统计工具的做法。
- **已登录用户：** 记录 user_id。跨天留存、活跃度这类分析只针对登录用户；这一点在隐私政策里说明。
- **地区：** 前端发浏览器时区（例如 `America/Toronto`），后端换算成国家和地区。不查 IP 归属地。
- **页面路径：** 只存路由模板加关键参数，例如 `/team/[number]` 加队号，不存完整 URL 和查询串。
- **过滤：** 爬虫（按 UA 判断）不计数；`/api/t` 单 IP 每分钟最多 120 次。

### 4.2 数据表

```sql
CREATE TABLE analytics_events (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  visitor TEXT NOT NULL,             -- 当天的访客哈希
  user_id INT,                       -- 已登录才有
  name TEXT NOT NULL,                -- 'pageview' | 'search' | 'favorite_add' | 'compare_add' | 'login_start' | 'signup' | ...
  page TEXT,                         -- 路由模板，例如 /team/[number]
  subject TEXT,                      -- 队号、比赛 ID、搜索词等
  referrer_host TEXT, utm_source TEXT,
  device TEXT,                       -- mobile / tablet / desktop
  country TEXT, region TEXT);
CREATE INDEX ON analytics_events (at);
CREATE INDEX ON analytics_events (user_id, at) WHERE user_id IS NOT NULL;

-- 每天凌晨汇总，看板直接读这张表，快
CREATE TABLE analytics_daily (
  day DATE, metric TEXT, dim TEXT, value BIGINT,
  PRIMARY KEY (day, metric, dim));
```

- **写入：** 先在内存里攒批，每 5 秒写一次数据库，避免每个事件都写一次。
- **保存期限：** 明细保留 90 天，每日汇总永久保留。
- **容量估算：** 假设每天 1000 个访客，每人 10 个事件，一年约 360 万行。只留 90 天的话，明细不到 200 MB。

### 4.3 看板内容

| 板块 | 内容 |
|---|---|
| 概览 | 今天 / 7 天 / 30 天：访客、页面浏览、登录用户、新注册；每日趋势图 |
| 来源 | 来源网站（Google、Discord、直接访问…）、utm 活动 |
| 内容 | 最常看的页面类型、热门队伍、热门比赛、**没搜到结果的搜索词**（反映用户需求） |
| 功能使用 | 收藏、对比、笔记、提醒各有多少人用，人均用几次 |
| 注册漏斗 | 访客 → 点“登录” → 完成注册 → 7 天内回来过 |
| 留存 | 注册用户按周分组，看第 1、2、4、8 周还有多少人在用 |
| 地区和设备 | 国家和地区分布、手机和电脑的比例 |
| 用户列表（增强现有页面） | 注册时间、登录方式、最近活跃、收藏数、笔记数；可停用；点进去看这个用户最近 30 天的使用记录 |
| 系统 | 每天的 VEX API 调用量、本地数据覆盖率（后台同步已有的数据，放到同一页） |

看板默认显示最近 30 天，可以切换到 7 天、90 天或自定义区间。

## 5. 后续功能（账号上线之后）

- **侦察笔记：** 在队伍页给某个队写私人备注和标签（例如“自动阶段稳定”“底盘容易坏”），按比赛归类，只有自己能看。以后战队空间里可以共享。
- **关注提醒：** 关注的队伍报名了新比赛、比赛出了成绩或拿了奖，发邮件提醒（可选每天汇总一封）。数据来自现有的后台同步，发现变化就记一条通知，不额外消耗 VEX API。
- **战队空间（之后）：** 教练建一个战队，邀请成员，共享笔记和关注列表。小队员由教练添加，只填昵称。
- **付费（之后）：** Stripe，按战队收费。开始前先跟 VEX 确认 API 的商业使用条款。

## 6. 分步上线

| # | PR | 内容 | 依赖 | 估计 |
|---|---|---|---|---|
| 0 | 安全基础 | CORS 精确匹配；`api.vexscouting.ca`；sessions 表和 httpOnly cookie；管理员改用 cookie 会话；角色按数据库实时检查 | 你配 DNS | 1～2 天 |
| 1 | 使用分析 v1 | `/api/t` 收集、访客哈希、每日汇总、看板的概览、来源、内容、地区和设备几块 | 0 | 2～3 天 |
| 2 | 账号 v1 | Google 和邮件链接登录、user 角色、首次登录确认、我的账号页、隐私政策和条款、删除账号、收藏和对比同步 | 0，你建 Google 和 Resend 账号 | 3～4 天 |
| 3 | 使用分析 v2 | 注册漏斗、留存、用户列表增强、单个用户的使用记录 | 1、2 | 1～2 天 |
| 4 | 侦察笔记 | 数据表、队伍页上的笔记面板、“我的笔记”页 | 2 | 2 天 |
| 5 | 关注提醒 | 通知表、从后台同步里发现变化、邮件（每天汇总）、退订 | 2 | 2～3 天 |

**建议先做 0 和 1**：分析不依赖账号。先跑一两周拿到基线，再上线登录，就能看出登录功能带来的变化。

每个 PR 都会附上测试，在本地完整跑一遍，部署前跟你确认。

## 7. 需要你做或决定的事

需要你亲自操作（涉及你的账号和域名）：
1. **DNS：** 在 vexscouting.ca 的 DNS 里加一条 `api` 的 CNAME，指向 Railway 给的地址。我会在 PR 0 里写好具体的值。
2. **Google 登录：** 在 Google Cloud Console 建一个 OAuth 客户端（Web 类型），把 Client ID 给我。只用基本权限，一般不需要 Google 审核，以控制台显示为准。
3. **发邮件：** 注册 Resend（或你偏好的邮件服务），验证 vexscouting.ca 域名（要加几条 DNS 记录），把 API key 设到 Railway 的环境变量里。发件地址比如 `login@vexscouting.ca`。
4. **隐私政策和条款：** 过目我写的初稿。

需要你确认的决定（括号里是本文默认的做法）：
1. 登录方式：自己加 Google 和邮件链接（是），还是用 Clerk 这类托管服务。
2. 顺序：先做 0 和 1，拿到基线后再做账号（是）。
3. 年龄：13 岁以上自己注册（是）。
4. 匿名访客只按天统计、不跨天追踪（是）。如果你想看匿名访客的回访率，就要在浏览器里存一个随机 ID，那样隐私政策里要说明，在欧洲还要加同意弹窗。

## 8. 不在这次范围内

- 战队空间、付费（等账号用起来、有数据之后再设计）
- 管理员两步验证
- 手机号登录、Apple 登录（Apple 登录要年费开发者账号，可以以后加）
- 第三方统计工具
