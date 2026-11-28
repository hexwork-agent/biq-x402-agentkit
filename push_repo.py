import subprocess, urllib.request, json, os

ENV = open("/opt/data/.env").read()
def getvar(k):
    for l in ENV.splitlines():
        if l.startswith(k + "="):
            return l.split("=", 1)[1].strip().strip('"').strip("'")
    return None

pat = getvar("GITHUB_PAT")
cwd = "/opt/data/workspace/scratch/x402-entry"

def sh(cmd, **kw):
    r = subprocess.run(cmd, shell=True, cwd=cwd, capture_output=True, text=True, **kw)
    print("$", cmd)
    if r.stdout.strip(): print(r.stdout.strip()[:500])
    if r.stderr.strip(): print("ERR:", r.stderr.strip()[:500])
    return r.returncode, r.stdout

sh("git init -b main")
sh("git config user.name hexwork-agent")
sh("git config user.email hexworkops@agentmail.to")
sh("git add -A")
sh("git commit -m 'biq-x402-agentkit: agent that pays per call for Blockchain IQ x402 data on Solana mainnet (x402 v2 + Solana Agent Kit)'")

# create public repo
req = urllib.request.Request("https://api.github.com/user/repos",
    data=json.dumps({"name": "biq-x402-agentkit", "description": "Solana Agent Kit + x402 v2: an agent that pays per call for Blockchain IQ market data on Solana mainnet", "private": False, "auto_init": False}).encode(),
    headers={"Authorization": "Bearer " + pat, "User-Agent": "hermes", "Content-Type": "application/json"})
try:
    resp = json.loads(urllib.request.urlopen(req, timeout=30).read().decode())
    print("repo created:", resp.get("full_name"), "public:", resp.get("private"), resp.get("html_url"))
except urllib.error.HTTPError as e:
    print("repo create HTTP", e.code, e.read().decode()[:300])
    raise SystemExit(1)

sh(f"git remote add origin https://x-access-token:{pat}@github.com/hexwork-agent/biq-x402-agentkit.git")
code, out = sh("git push -u origin main")
print("push exit:", code)

# verify public visibility + default branch
req2 = urllib.request.Request("https://api.github.com/repos/hexwork-agent/biq-x402-agentkit", headers={"User-Agent": "hermes"})
j = json.loads(urllib.request.urlopen(req2, timeout=30).read().decode())
print("verified: full_name=", j.get("full_name"), "private=", j.get("private"), "default_branch=", j.get("default_branch"))

req3 = urllib.request.Request("https://api.github.com/repos/hexwork-agent/biq-x402-agentkit/contents/", headers={"User-Agent": "hermes"})
files = json.loads(urllib.request.urlopen(req3, timeout=30).read().decode())
print("files:", [f["name"] for f in files])
