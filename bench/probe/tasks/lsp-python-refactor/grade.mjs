import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const pyright = spawnSync("basedpyright", ["--level", "error"], { encoding: "utf8", timeout: 60000, killSignal: "SIGKILL" });
if (pyright.status !== 0) { pass = false; detail.push(`basedpyright failed: ${(pyright.stdout + pyright.stderr).slice(-500)}`); }

const tests = spawnSync("python3", ["-m", "unittest", "discover", "-s", "test", "-t", "."], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`unittest failed: ${(tests.stdout + tests.stderr).slice(-400)}`); }

const hidden = spawnSync("python3", ["-c", `
from src.models import Customer, Subscription
from src.notify import billing_notice
from src.pricing import revenue_by_plan
from src.service import SubscriptionService
from src.storage import Store

st = Store()
st.add_customer(Customer("c1", "Zoe", "zoe@example.com"))
st.add_subscription(Subscription("s1", "c1", "free", 0, "active"))
st.add_subscription(Subscription("s2", "missing", "pro", 1000, "active"))
st.add_subscription(Subscription("s3", "c1", "enterprise", 500, "canceled"))
svc = SubscriptionService(st)
assert svc.active_notices() == ["To zoe@example.com: Zoe (free/active) - $0.00"]
assert revenue_by_plan(st.list_subscriptions()) == {"free": 0, "pro": 1000, "enterprise": 0}
assert svc.summary() == {
    "total_cents": 1000,
    "by_plan": {"free": 0, "pro": 1000, "enterprise": 0},
    "active_count": 2,
    "paused_count": 0,
    "canceled_count": 1,
}
assert billing_notice(Customer("c2", "NoMail", None), Subscription("s4", "c2", "pro", 505, "paused")) is None
`], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (hidden.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(hidden.stdout + hidden.stderr).slice(-400)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
