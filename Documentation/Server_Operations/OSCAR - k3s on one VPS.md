# OSCAR — k3s on one VPS

## License and Copyright
This document is the property of UIC (Union Internationale des Chemins de fer).
"This material is copyrighted by UIC © 2026."

---

Step by step: OSCAR on one Ubuntu machine with [k3s](https://k3s.io), each
run in a pod of its own (pod mode), behind the Traefik that k3s ships. Use it
for a test installation beside the production VPS, or for a production on one
machine. The details behind each step are in the
[Kubernetes and OpenShift Deployment Guide](OSCAR%20-%20Kubernetes%20and%20OpenShift%20Deployment%20Guide.md).

**Tested.** On every change to these files, and every week, the job
"k3s on one machine" of `.github/workflows/ci-kubernetes.yml` follows this
document on a fresh machine:
- the same k3s version and files;
- k3s started on SQLite, then converted to etcd as section 9 does, a Secret
  made before still readable after;
- a scenario run on the OSDM simulator, in a pod of its own;
- Traefik's redirect, body limit and client address;
- what a run pod may reach;
- the monitoring of section 8a: what Prometheus reads, the alerts, Grafana
  behind OSCAR's sign-in, the logs in Loki, who reaches what.

Only Let's Encrypt is left out: the CI machine has no public name.

| Step | What |
|---|---|
| 1 | The machine, its name and its firewall |
| 2 | The files |
| 3 | k3s |
| 4 | The runs' namespace |
| 5 | A new OSCAR: its namespace and secrets |
| 6 | A new OSCAR |
| 6a | Or: OSCAR from a backup (recovery, or the move from the VPS) |
| 7 | A new OSCAR: first administrator, e-mail, parallel runs |
| 8 | A test on the simulators |
| 8a | Monitoring: Prometheus, Grafana, Loki |
| 9 | Looking after it |
| 10 | Removing it |
| 11 | When something does not work |

**After step 4 the way forks:**
- **a new OSCAR**, with an empty database: 5, 6, 7, then 8 and 8a;
- **OSCAR from a backup** (a recovery, or the move from the VPS): 6a
  **instead of** 5 to 7. Section 5 makes new keys, which cannot read a
  backup's data.

**Your values.** The commands below need a few values of your own. In each
block they are the **first lines, in capitals, marked `# ← yours`**: change
them there, then paste the whole block. Nothing else in a block is to be
changed (not even `oscar.example.org`, which a `sed` replaces for you). Each
block sets them again, because a value is lost when the SSH session ends.

| Value | What to put | Where to find it | Steps |
|---|---|---|---|
| `HOST` (`$HostName` in PowerShell) | the machine's DNS name, e.g. `oscar-test.example.org` | the A record of section 1, *The name* | 1, 6, 6a, 7, 8a |
| `LE_EMAIL` | the e-mail Let's Encrypt writes to about the certificate | yours, or your team's | 3 |
| `ARCHIVE` | the backup's file name, e.g. `oscar-backup-20261110-091500.tar.gz.gpg` | `ls ~/oscar-backups` on the VPS, or the folder that keeps the archives | 6a |
| `RELEASE` | a release tag, e.g. `release-2026.732` | the backup's `release_tag` (6a step 1) or a later one ([releases](https://github.com/TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner/releases)) | 6a |
| `ME` | your account on this machine: `root`, or the user you sign in with | how you connect with `ssh` | 6a |

## 1. The machine, its name and its firewall

- **Ubuntu 24.04 LTS.** 4 vCPU and 8 GB at least. Each run is a pod of its
  own, which costs more CPU than a run on the VPS: count about one scenario
  at a time per vCPU (section 7). 8 vCPU and 16 GB run about 8 at once; 20 at
  once need about 20 vCPU. 40 GB of disk.
- **OSCAR's server may take 3 GiB of memory** (the overlay's
  `server-memory.yaml`, #1254): the kernel keeps the pages of its database
  there, so a large database (one moved from the VPS) is read from memory,
  not from the disk. With 1 GiB, a 10 GB database made storing a run's
  results 2 to 3 times slower at the start of a batch. Those 3 GiB include
  SQLite's page cache (64 MB) and its memory map (256 MB, pages of that same
  kernel cache), from server 1.11.517 (#1237): keep at least 1 GiB above
  them. The monitoring takes about 1.5 GB more (section 8a).
- **The server's heap is named with those 3 GiB** (server 1.11.676, #1719):
  `server-memory.yaml` starts Node with `--max-old-space-size=1536`, half of
  the limit, which is what Node took from it when nothing was named. A limit
  changed there changes the two lines. The server's start says what it was
  given (`Process settings`: `heapLimitMb` 1728, the old space and its young
  generation; `threadPoolSize` 16).
- **The server keeps an idle connection 95 s, longer than Traefik's 90 s**
  (same version): Traefik closes it first, so no request is sent on a
  connection the server has just closed, which Traefik answered itself with
  `502 Bad Gateway`. Such an answer is in neither OSCAR's log nor its
  metrics. To compare before and after, count Traefik's `502`s over a batch:
  `traefik_service_requests_total{code="502"}` where its metrics are
  scraped, or its access log where it is switched on. Not measured on a
  cluster yet.
- **A disk that writes quickly to the end** (SSD or NVMe). k3s keeps the
  cluster's state in etcd, which waits for each of its writes to reach the
  disk. Section 3 checks the disk before k3s is installed.
- **Nothing else on ports 80 and 443**: no nginx, no OSCAR Docker stack on
  this machine.
- **A DNS name pointing at the machine**, before section 6 (below).
- **A firewall in front of the machine: inbound 22, 80 and 443 only**, set
  before section 3 (below).
- The tools this document uses:

```bash
sudo apt-get update && sudo apt-get install -y git jq openssl curl
```

### The name

OSCAR is reached by a name of your own (for example `oscar-test.example.org`),
which Let's Encrypt checks before it gives the certificate. Make it at the DNS
host of your domain (the registrar, or wherever the domain's records are kept):

| Type | Name | Value |
|---|---|---|
| A | `oscar-test` (the part before your domain) | the machine's IPv4 address, from the hosting provider's panel |

No AAAA record (IPv6) while the firewall lets only IPv4 through: Let's
Encrypt and browsers would try IPv6 first. A new record takes a few minutes
to be seen. Check it from your PC, in PowerShell:

```powershell
$HostName = 'oscar-test.example.org'   # ← yours: the machine's DNS name
Resolve-DnsName $HostName -Type A
```

It must give the machine's address. **Everywhere below, `oscar-test.example.org`
stands for your name**: in each `HOST=` (or `$HostName =`) line marked
`# ← yours`, and in Grafana's address. Put yours each time. (`oscar.example.org`, without `-test`, is another thing: the name
written in the deployment files, which section 6's `sed` replaces.)

### The firewall

Set it **before section 3**. From its first start k3s listens on every
address: its API (port 6443) gives every right on the cluster to whoever
holds a token, and its kubelet (10250) runs commands in the pods. Use the
**hosting provider's firewall**, which filters the traffic before it reaches
the machine:

| Inbound | From | What for |
|---|---|---|
| TCP 22 | your own addresses if they are fixed, else anywhere | SSH |
| TCP 80 | anywhere | http, which Traefik sends to https |
| TCP 443 | anywhere | OSCAR and Grafana; Let's Encrypt checks the certificate there |
| anything else | **blocked** | among them 6443 (k3s's API), 10250 (the kubelet), 9100 (the machine's exporter, section 8a) |

Outbound stays open: OSCAR reaches the providers, the simulator, the mail
server, GitHub, the image registries and Let's Encrypt from here.

- **Contabo**: customer panel → *Network* → *Firewall* → create a firewall
  with three inbound rules, TCP 22, 80 and 443, every other inbound traffic
  blocked; then assign it to the VPS. Other hosts have the same under another
  name (OVHcloud: the *Edge Network Firewall* of the machine's IP; Hetzner:
  *Firewalls*).
- **Ubuntu's own firewall stays off**: `sudo ufw disable`. k3s advises it,
  because ufw's rules get in the way of the pods' traffic. If your host has no
  firewall of its own, choose one that does: a firewall on the machine itself
  must let the pods' networks through, which this guide does not cover.

**Check it from your PC** once k3s and Traefik run (end of section 3), with
your machine's name. In PowerShell:

```powershell
$HostName = 'oscar-test.example.org'   # ← yours: the machine's DNS name
Test-NetConnection $HostName -Port 443 -InformationLevel Quiet
Test-NetConnection $HostName -Port 6443 -InformationLevel Quiet
Test-NetConnection $HostName -Port 10250 -InformationLevel Quiet
Test-NetConnection $HostName -Port 9100 -InformationLevel Quiet
```

443 must answer `True`; 6443, 10250 and 9100 `False` (after a few seconds
each). From Linux or macOS: `nc -zv -w 5 oscar-test.example.org 6443` must
fail. A `True` on any of the last three: the firewall is not applied to this
machine, or lets that port through.

## 2. The files

```bash
sudo mkdir -p /opt/oscar && sudo chown "$USER" /opt/oscar
git clone https://github.com/TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner.git /opt/oscar
cd /opt/oscar
```

Every command below runs from `/opt/oscar`.

## 3. k3s

**First, the machine's name lookups.** k3s downloads its images by name, and
OSCAR's pods find the providers through the machine's resolvers. Some hosts'
resolvers answer slowly: in November 2026, Contabo's took 5 s for one name,
and k3s's image downloads failed. Check:

```bash
time getent hosts auth.docker.io
```

If `real` is over a second, or no address comes back, give the machine and
k3s's pods public resolvers before going on. First check that each of them
answers this machine. CoreDNS sends each of the pods' queries to one of its
resolvers at random, so one that refuses makes that share of the runs' name
lookups fail, and nothing logs it: in December 2026 `9.9.9.9` refused every
query from the test machine, and one run in two of a batch failed (#1545).
This asks each resolver three names, three times:

```bash
python3 - 1.1.1.1 8.8.8.8 <<'PY'
import random, socket, struct, sys

def answers(server, name):
    query = struct.pack(">HHHHHH", random.randint(0, 65535), 0x0100, 1, 0, 0, 0)
    query += b"".join(bytes([len(p)]) + p.encode() for p in name.split(".")) + b"\x00\x00\x01\x00\x01"
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(3)
    try:
        s.sendto(query, (server, 53))
        reply = s.recv(4096)
        return (reply[3] & 15) == 0 and struct.unpack(">H", reply[6:8])[0] > 0
    except OSError:
        return False
    finally:
        s.close()

for server in sys.argv[1:]:
    ok = all(answers(server, n) for n in ("auth.docker.io", "github.com", "ghcr.io") for _ in range(3))
    print(server, "answers" if ok else "REFUSES OR DOES NOT ANSWER: give another")
PY
```

Each line ends with `answers`. A resolver that does not: replace it, in this
check and in both files below, by another public one (`1.0.0.1`, `8.8.4.4`).
Then:

```bash
sudo mkdir -p /etc/systemd/resolved.conf.d /etc/rancher/k3s
sudo tee /etc/systemd/resolved.conf.d/public-dns.conf > /dev/null <<'EOF'
[Resolve]
DNS=1.1.1.1 8.8.8.8
EOF
sudo systemctl restart systemd-resolved
sudo tee /etc/rancher/k3s/resolv.conf > /dev/null <<'EOF'
nameserver 1.1.1.1
nameserver 8.8.8.8
EOF
time getent hosts auth.docker.io
```

The second lookup answers in a few hundredths of a second. Two files, because
the machine and the pods do not read the same list:
- `public-dns.conf` is the machine's (k3s's image downloads). It puts the
  public resolvers first; the host's own stay as a fallback.
- `/etc/rancher/k3s/resolv.conf` is the pods'. k3s gives it to CoreDNS, which
  every pod asks (OSCAR, the runs, the monitoring). Without it k3s gives
  CoreDNS the machine's whole list, the slow resolvers included, and CoreDNS
  picks among them at random. The install below names it in k3s's settings.

On a machine that must use your organisation's own resolvers, ask its network
team instead.

Then put Traefik's settings in place, with your e-mail. `LE_EMAIL` is the
e-mail Let's Encrypt writes to about your certificate: yours, or your team's.

```bash
LE_EMAIL=CHANGE-ME              # ← yours: your real e-mail (never an example.org one)
cd /opt/oscar
sudo mkdir -p /etc/rancher/k3s /var/lib/rancher/k3s/server/manifests
sudo cp OSCAR_Deploy/kubernetes/k3s/traefik-config.yaml /var/lib/rancher/k3s/server/manifests/traefik-config.yaml
sudo sed -i "s/CHANGE-ME@example.org/$LE_EMAIL/" /var/lib/rancher/k3s/server/manifests/traefik-config.yaml
grep -n 'email:' /var/lib/rancher/k3s/server/manifests/traefik-config.yaml
```

The `grep` must show `email:` followed by your address. `CHANGE-ME`, or an
address at `example.org` or `example.com`, there: change the `LE_EMAIL=` line
and run the block again (it copies the file again first). Let's Encrypt
refuses such an address, and nothing says so until the browser warns about
Traefik's own certificate at section 6.

Then the disk, for etcd. k3s keeps the cluster's state in etcd (below), which
waits for each of its writes to reach the disk; etcd's FAQ asks for 99 % of
those waits under 10 ms. This is the test etcd's FAQ points to, run where k3s
will keep its data, while nothing else works the disk:

```bash
sudo apt-get install -y fio
sudo mkdir -p /var/lib/rancher/disk-check
sudo fio --rw=write --ioengine=sync --fdatasync=1 --directory=/var/lib/rancher/disk-check --size=22m --bs=2300 --name=etcd-disk | grep -A7 'fsync/fdatasync'
sudo rm -rf /var/lib/rancher/disk-check
```

Read the line `sync percentiles`, then `99.00th=[ … ]`: the unit is on that
line (`usec`, microseconds, or `msec`). Under 10 ms (10000 usec): go on.
Above: k3s works, but under a batch etcd waits for the disk and logs *slow
fdatasync*; choose a machine with a faster disk if you can.

Then the machine's kernel settings, k3s's settings, and the pinned k3s:

```bash
cd /opt/oscar
sudo cp OSCAR_Deploy/kubernetes/k3s/sysctl-oscar.conf /etc/sysctl.d/90-oscar-k3s.conf
sudo sysctl --system > /dev/null
sysctl fs.inotify.max_user_instances
sudo cp OSCAR_Deploy/kubernetes/k3s/config.yaml /etc/rancher/k3s/config.yaml
if [ -f /etc/rancher/k3s/resolv.conf ]; then echo 'resolv-conf: /etc/rancher/k3s/resolv.conf' | sudo tee -a /etc/rancher/k3s/config.yaml; fi
sudo install -D -m 0644 OSCAR_Deploy/kubernetes/k3s/cert-permissions.conf /etc/systemd/system/k3s.service.d/oscar-cert-permissions.conf
sudo install -D -m 0644 OSCAR_Deploy/kubernetes/k3s/leader-election.conf /etc/systemd/system/k3s.service.d/oscar-leader-election.conf
curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION=v1.36.6+k3s1 sh -
```

The `sysctl` line prints `fs.inotify.max_user_instances = 8192`. Another
value means a line of `/etc/sysctl.conf` sets the same key: that file is read
last, so its line wins (GitHub's build machines have one). Remove that line
(`sudo sed -i '/^[[:space:]]*fs\.inotify\.max_user_instances/d' /etc/sysctl.conf`),
then run `sudo sysctl --system > /dev/null` again. The `if` line prints
`resolv-conf: /etc/rancher/k3s/resolv.conf` when you wrote the pods'
resolvers above, and nothing otherwise.

What the five files do:
- [`k3s/sysctl-oscar.conf`](../../OSCAR_Deploy/kubernetes/k3s/sysctl-oscar.conf):
  the machine's inotify instances go from Ubuntu's 128 to 8192, the usual
  value on Kubernetes nodes. k3s and each container hold some, and the kubelet
  takes one more for each pod log it follows. Under a campaign of 15 runs the
  limit was reached and run pods' logs were cut ("failed to create fsnotify
  watcher: too many open files", #1336). Read again at every boot.
- [`k3s/config.yaml`](../../OSCAR_Deploy/kubernetes/k3s/config.yaml):
  - the kubeconfig, which holds every right on the cluster, is root's only;
  - Kubernetes Secrets (OSCAR's `ENCRYPTION_KEY` among them) are encrypted
    on disk;
  - the cluster's state is kept in etcd (`cluster-init`), not in k3s's
    default, kine over SQLite. Under a batch, kine's clean-up of old versions
    did not finish in time, and k3s stopped: the runs going froze for two
    minutes and new ones failed (#1271). A machine installed before is
    converted in section 9, *k3s on etcd*;
  - no leader election for the controller manager, the scheduler and the
    cloud controller manager (`leader-elect=false`): on one machine there is
    no other candidate, and a controller that cannot renew its lease in time,
    because etcd waits for a disk that has stalled, stops the whole of k3s
    (#1548). A machine installed before gets it in section 9, *No leader
    election on one machine*. For one machine only: a cluster of several
    servers needs the election, so these three lines go before a second
    server joins.

  This file must be in place before the first start.
- [`k3s/cert-permissions.conf`](../../OSCAR_Deploy/kubernetes/k3s/cert-permissions.conf):
  after each start of k3s, its certificates are readable by root only (the
  CIS benchmark of k3s, 1.1.20; section 9, *The CIS benchmark*). k3s renews
  them when it starts, so a renewed one is closed too.
- [`k3s/leader-election.conf`](../../OSCAR_Deploy/kubernetes/k3s/leader-election.conf):
  k3s's own controllers cannot turn their election off; they get a lease of
  10 minutes instead of 45 seconds (`CATTLE_ELECTION_LEASE_DURATION`). The
  lease names the machine, so a k3s that restarts takes it back at once.
  With `config.yaml`'s line, a disk that stalls slows k3s instead of stopping
  it.
- [`k3s/traefik-config.yaml`](../../OSCAR_Deploy/kubernetes/k3s/traefik-config.yaml):
  - `http` is sent to `https`;
  - Let's Encrypt certificates, by the TLS challenge on port 443, kept on the
    machine;
  - the client's own address reaches OSCAR, so its sign-in limit counts per
    person;
  - a slow upload is waited for as long as on the VPS.

Check, a minute or two after the install. Run the commands one at a time and
compare each answer with the table:

```bash
sudo kubectl get nodes
sudo kubectl -n kube-system rollout status deployment/traefik --timeout=5m
sudo kubectl -n kube-system get pods
```

| Command | The right answer | Otherwise |
|---|---|---|
| `get nodes` | One line: the machine's name, `Ready`, `control-plane,etcd` (`control-plane` alone for a moment: k3s adds the etcd role a little after its start), `v1.36.6+k3s1` | *No resources found*: k3s has not registered the machine yet, in the seconds after its start; ask again in a minute. `NotReady`: k3s is still starting; ask again in a minute. Still `NotReady` after 5 minutes: `sudo journalctl -u k3s --since -10min \| tail -n 50` says why. *The connection to the server 127.0.0.1:6443 was refused*: k3s is not running, `sudo systemctl status k3s`. |
| `rollout status … traefik` | `deployment "traefik" successfully rolled out` | *deployments.apps "traefik" not found*: k3s has not installed Traefik yet (its `helm-install-traefik` job); ask again in a minute. *timed out waiting*: the next command says which pod waits. |
| `get pods` | Every pod `Running` (READY `1/1`, `2/2` for `svclb-traefik-…`) or `Completed` (the two `helm-install-traefik…` jobs). The list: `coredns`, `local-path-provisioner`, `metrics-server`, `svclb-traefik`, `traefik`, `helm-install-traefik`, `helm-install-traefik-crd`. A job may show `RESTARTS` 1 or 2: it waited for Traefik's resource types. | `ImagePullBackOff` or `ErrImagePull` (often `svclb-traefik` and a `helper-pod-create-pvc-…`), Traefik `Pending`: k3s could not download an image, see section 11. `CrashLoopBackOff` on `traefik`: `sudo kubectl -n kube-system logs deploy/traefik --tail=30` says why, usually a typo in `traefik-config.yaml`. |

If you gave the pods public resolvers, check what they received:

```bash
sudo sh -c 'cat /var/lib/rancher/k3s/agent/containerd/io.containerd.grpc.v1.cri/sandboxes/*/resolv.conf' | grep nameserver | sort | uniq -c
```

Only `nameserver 10.43.0.10` (CoreDNS, which the pods ask), `nameserver
1.1.1.1` and `nameserver 8.8.8.8` (CoreDNS's own, or the ones you chose)
may appear, each with a count. Any other address is one of the host's resolvers: the `resolv-conf`
line is missing from `/etc/rancher/k3s/config.yaml` (section 11).

`kubectl` is k3s itself, which reads `/etc/rancher/k3s/k3s.yaml`. If another
`kubectl` was already installed, write `sudo k3s kubectl` instead.

Then the default ServiceAccount of each namespace there is mounts no token
(the CIS benchmark's 5.1.5). OSCAR's own namespaces carry it in their files;
these are k3s's:

```bash
for ns in $(sudo kubectl get namespaces -o name); do sudo kubectl -n "${ns#namespace/}" patch serviceaccount default -p '{"automountServiceAccountToken": false}'; done
```

Each line ends `patched` (or `no change` when run again). k3s's own pods
(CoreDNS, Traefik, metrics-server, the volume provisioner) use accounts of
their own, which keep their tokens.

Then check the firewall from your PC (section 1, *Check it from your PC*):
443 must answer `True`; 6443, 10250 and 9100 `False`. 443 `False` while every
pod above is right: the firewall does not let 443 through, or is not assigned
to this machine yet.

**Why Traefik and not ingress-nginx:** the community ingress-nginx stopped
being maintained in March 2026 (no more security fixes). Traefik is the one
k3s installs and updates itself.

## 4. The runs' namespace

The runs' namespace `oscar-runs`, its quota, its network policy, and the run
dispatcher's rights there:

```bash
cd /opt/oscar
sudo OSCAR_Deploy/kubernetes/apply-runs.sh
```

- Its last line is `── Closed to the run pods, besides private addresses:`
  and this machine's address. A run pod may reach public addresses, the
  providers tested, and this machine's own address is a public one: the
  script reads it from the cluster and adds it to what the run pods may not
  reach, so that they do not reach Kubernetes' own ports on the machine
  (#1502).
- It writes `OSCAR_Deploy/kubernetes/overlays/site-runs/` (git leaves it
  alone) and applies it. **Do not apply `OSCAR_Deploy/kubernetes/runs` by
  itself afterwards**: that takes the address out again. Run the script.
- A second public address of the machine, which `sudo kubectl get nodes -o
  wide` does not show, is given:
  `sudo NODE_ADDRESSES="203.0.113.7" OSCAR_Deploy/kubernetes/apply-runs.sh`.

**Now choose:** a new OSCAR, go on with section 5. OSCAR from a backup (a
recovery, or the move from the VPS), go to
[section 6a](#6a-or-oscar-from-a-backup-recovery-or-the-move-from-the-vps)
now, and skip sections 5 to 7.

## 5. OSCAR's namespace and secrets

**A new OSCAR only.** From a backup, go to
[section 6a](#6a-or-oscar-from-a-backup-recovery-or-the-move-from-the-vps):
the keys made here are new, and cannot read the backup's credentials, data
files and reports.

```bash
cd /opt/oscar
sudo kubectl create namespace oscar
sudo kubectl label namespace oscar pod-security.kubernetes.io/enforce=restricted
umask 077
printf 'ENCRYPTION_KEY=%s\nJWT_SECRET=%s\nPLATFORM_BOOTSTRAP_TOKEN=%s\nMETRICS_TOKEN=%s\n' \
  "$(openssl rand -hex 32)" "$(openssl rand -hex 64)" "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" > ~/oscar-secrets.env
sudo kubectl -n oscar create secret generic oscar-secrets --from-env-file="$HOME/oscar-secrets.env"
sudo kubectl -n oscar create secret generic oscar-runner --from-literal=RUN_AGENT_TOKEN="$(openssl rand -hex 32)"
cat ~/oscar-secrets.env
```

- **Copy `ENCRYPTION_KEY` into your password manager.** Without it, neither a
  backup nor this machine's disk can be read.
- Keep `PLATFORM_BOOTSTRAP_TOKEN` for step 7.
- Then remove the file:

```bash
shred -u ~/oscar-secrets.env
```

## 6. OSCAR

Copy the overlay to a folder of your own (`overlays/site`, which git leaves
alone, so a later `git pull` never meets your changes), write your name in
it, then deploy:

```bash
HOST=oscar-test.example.org     # ← yours: the machine's DNS name
cd /opt/oscar
cp -r OSCAR_Deploy/kubernetes/overlays/k3s OSCAR_Deploy/kubernetes/overlays/site
sed -i "s/oscar.example.org/$HOST/g" OSCAR_Deploy/kubernetes/overlays/site/kustomization.yaml OSCAR_Deploy/kubernetes/overlays/site/ingress.yaml
grep -rn "example.org" OSCAR_Deploy/kubernetes/overlays/site
sudo kubectl -n oscar apply -k OSCAR_Deploy/kubernetes/overlays/site
sudo kubectl -n oscar rollout status deployment/oscar-dispatcher
sudo kubectl -n oscar rollout status deployment/oscar
curl -sS --retry 5 --retry-delay 3 -w '\nHTTP %{http_code}\n' "https://$HOST/health"
```

- **Change only the `HOST=` line**: your name (section 1, *The name*).
  `oscar.example.org` in the `sed` is not to be changed: it is the name
  written in the overlay's files (the Ingress's host, `APP_URL`,
  `ALLOWED_REDIRECT_HOSTS`), and `sed` replaces it with `$HOST`. The `grep`
  prints nothing when every one was replaced.
- `overlays/site` there already, from an earlier attempt: `cp` would put the
  new copy inside it. Remove it first
  (`rm -rf OSCAR_Deploy/kubernetes/overlays/site`).
- [`overlays/k3s`](../../OSCAR_Deploy/kubernetes/overlays/k3s/) runs OSCAR in
  pod mode. Its images are the published ones of a release
  (`ghcr.io/top-phe/oscar` and `oscar-run`): `newTag` and `RUN_IMAGE` name the
  same release.
- The overlay has kept run pods on (`RUN_KEPT_PODS=on`, #1727): the runs of
  a batch go one after another to a pod kept for that batch. What that is,
  and how to switch it off: section 9, *Kept run pods*.
- The first `https` request can take a minute while Traefik obtains the
  certificate.
- `/health` names the release and says `"compatibility_status": "tested"`,
  then `HTTP 200`. *SSL certificate problem: self-signed certificate* and
  `HTTP 000`: OSCAR may be running, but Traefik has no certificate yet
  (section 11, *Traefik's own certificate*).
- A line `no available server` above the answer: `curl` first asked before
  Traefik had taken the new pod, and asked again (`--retry`: five times,
  3 s apart). Only `HTTP 503` as the last line is a fault (section 11).

## 6a. Or: OSCAR from a backup (recovery, or the move from the VPS)

To bring back an OSCAR that was lost, or to move the VPS's, from a backup
([Disaster Recovery](OSCAR%20-%20Disaster%20Recovery.md)): do sections 1 to 4,
then this section **instead of** sections 5 to 7. Everything that is in the
database comes with it: companies, providers, users and their passwords,
endpoints and credentials, Test Frameworks, findings, run history, and Admin
→ *Server Config* (the mail server and the alert recipients included).

**Sections 5, 6 or 7 done already on this machine?** Nothing to undo:
- step 3 replaces section 5's keys with the backup's (the keys you kept from
  section 5 are no longer used);
- step 4 says what to do with the `overlays/site` folder of section 6;
- step 5 replaces the database, an administrator made in section 7 included.

**1. The backup on this machine.** Copy the archive and its `.sha256` here
([Disaster Recovery](OSCAR%20-%20Disaster%20Recovery.md#5a-the-archive-on-the-new-machine),
section 5a, in full):
- **a real disaster**: from where the archives are kept off the server (for
  now the PC). A home upload is slow (hours for 17 GB): start it first.
- **a drill, or the move, while the VPS still runs**: straight from the VPS,
  much faster. On the VPS, as the user that runs the backups:

  ```bash
  ARCHIVE=oscar-backup-YYYYMMDD-HHMMSS.tar.gz.gpg   # ← yours: ls ~/oscar-backups
  HOST=oscar-test.example.org                      # ← yours: this machine's DNS name
  ME=root                                          # ← yours: your account on this machine
  scp ~/oscar-backups/"$ARCHIVE" ~/oscar-backups/"$ARCHIVE".sha256 "$ME@$HOST":~/
  ```

Check here that the copy is whole: the line must end with `OK` (`FAILED`:
copy it again).

```bash
ARCHIVE=oscar-backup-YYYYMMDD-HHMMSS.tar.gz.gpg   # ← yours: the file copied here
echo "$(cat ~/"$ARCHIVE".sha256)  $HOME/$ARCHIVE" | sha256sum -c -
```

Then open it in a folder only you can read: it holds the encryption key and
every account's password hash. The passphrase is asked.

```bash
ARCHIVE=oscar-backup-YYYYMMDD-HHMMSS.tar.gz.gpg   # ← yours: the file copied here
sudo apt-get install -y gnupg
mkdir -m 700 ~/oscar-restore
gpg --decrypt ~/"$ARCHIVE" | tar -xz -C ~/oscar-restore
jq . ~/oscar-restore/manifest.json
```

`release_tag` is the release the backup was made with. **This machine runs
that release or a later one, never an earlier one**: the first start migrates
the database forward, and a migration is not undone.

**2. The files of that release** (or a later one, the same in steps 2 and 4):

```bash
RELEASE=release-YYYY.NNN        # ← yours: release_tag above, or a later release
cd /opt/oscar
git fetch --tags origin
git checkout "$RELEASE"
sudo OSCAR_Deploy/kubernetes/apply-runs.sh
```

git answers *You are in 'detached HEAD' state*: normal, the files are pinned
to that release and nothing is committed here. `git pull` does not work in
that state: a later release is taken the same way (section 9, *A new OSCAR
release*). The script gives the runs' namespace the dispatcher's rights of
that release (section 4 applied those of the files checked out then): what
did not move prints `unchanged`. A release from before December 2026 has no
such script: `sudo kubectl apply -k OSCAR_Deploy/kubernetes/runs` there.

**3. OSCAR's secrets, with the backup's keys.** The same `ENCRYPTION_KEY`, or
the stored credentials, data files and reports cannot be read; the same
`JWT_SECRET`; a new `METRICS_TOKEN`; no `PLATFORM_BOOTSTRAP_TOKEN` (the
administrators come with the database). The namespace and `oscar-runner` are
made only when missing, and `oscar-secrets` is replaced if section 5 made one:

```bash
cd /opt/oscar
sudo kubectl get namespace oscar > /dev/null 2>&1 || sudo kubectl create namespace oscar
sudo kubectl label namespace oscar pod-security.kubernetes.io/enforce=restricted --overwrite
umask 077
grep -E '^(ENCRYPTION_KEY|JWT_SECRET)=' ~/oscar-restore/.env > ~/oscar-secrets.env
printf 'METRICS_TOKEN=%s\n' "$(openssl rand -hex 32)" >> ~/oscar-secrets.env
sudo kubectl -n oscar delete secret oscar-secrets --ignore-not-found
sudo kubectl -n oscar create secret generic oscar-secrets --from-env-file="$HOME/oscar-secrets.env"
sudo kubectl -n oscar get secret oscar-runner > /dev/null 2>&1 || sudo kubectl -n oscar create secret generic oscar-runner --from-literal=RUN_AGENT_TOKEN="$(openssl rand -hex 32)"
shred -u ~/oscar-secrets.env
```

Check that OSCAR has the backup's key, without showing it: the two lines must
be the same.

```bash
sudo kubectl -n oscar get secret oscar-secrets -o jsonpath='{.data.ENCRYPTION_KEY}' | base64 -d | sha256sum
grep '^ENCRYPTION_KEY=' ~/oscar-restore/.env | cut -d= -f2- | tr -d "\"'\n" | sha256sum
```

Different: the values are between quotes in `~/oscar-restore/.env`. Remove the
quotes around `ENCRYPTION_KEY` and `JWT_SECRET` there (`nano`), then run the
two blocks again.

**4. OSCAR**, as in section 6, with the images of the release of step 2: the
overlay in the files names an older one.

```bash
HOST=oscar-test.example.org     # ← yours: this machine's DNS name
RELEASE=release-YYYY.NNN        # ← yours: the release of step 2
cd /opt/oscar
rm -rf OSCAR_Deploy/kubernetes/overlays/site
cp -r OSCAR_Deploy/kubernetes/overlays/k3s OSCAR_Deploy/kubernetes/overlays/site
sed -i "s/oscar.example.org/$HOST/g" OSCAR_Deploy/kubernetes/overlays/site/kustomization.yaml OSCAR_Deploy/kubernetes/overlays/site/ingress.yaml
sed -i "s/release-[0-9]*\.[0-9]*/$RELEASE/" OSCAR_Deploy/kubernetes/overlays/site/kustomization.yaml
grep -n "release-\|$HOST" OSCAR_Deploy/kubernetes/overlays/site/kustomization.yaml OSCAR_Deploy/kubernetes/overlays/site/ingress.yaml
sudo kubectl -n oscar apply -k OSCAR_Deploy/kubernetes/overlays/site
sudo kubectl -n oscar rollout status deployment/oscar --timeout=600s
```

- `HOST` as in section 6 (for a test while the VPS runs, a test name, step 9).
- The block starts again from the release's files (`rm -rf`, then `cp`), so
  it can be run again after a mistake, and an `overlays/site` left by section
  6 does not get in the way.
- The `grep` shows your release twice (`newTag`, `RUN_IMAGE`) and your name
  three times (`APP_URL`, `ALLOWED_REDIRECT_HOSTS`, the Ingress's host).
  `YYYY` there means `RELEASE` was not changed: OSCAR then asks for an image
  that does not exist, and the rollout waits (`0 of 1 updated replicas`,
  then *exceeded its progress deadline*). Change the line and run the block
  again.
- The overlay has kept run pods on (section 9, *Kept run pods*). **With a
  `RELEASE` before 2026.638, switch them off** once this block has run (the
  block of that section): those releases do not yet take a run's end only
  with the value given for that run (#1476).
- OSCAR starts with an empty database: **do not create an administrator**.

**5. The data.** OSCAR stops for the copy, the database is checked against
`manifest.json` (users, companies), then OSCAR starts again and migrates it.
Leave OSCAR alone while the load runs (no `kubectl scale` or `rollout
restart` from another window): the load stops it and starts it again itself.

```bash
HOST=oscar-test.example.org     # ← yours: this machine's DNS name
cd /opt/oscar
sudo OSCAR_Deploy/kubernetes/oscar-data.sh load ~/oscar-restore/data
sudo kubectl -n oscar rollout status deployment/oscar --timeout=900s
sudo kubectl -n oscar get deployment oscar
curl -sS --retry 5 --retry-delay 3 -w '\nHTTP %{http_code}\n' "https://$HOST/health"
```

When it works, the load prints these lines in this order (the numbers are the
backup's; the copy itself takes a while):

```
── stopping OSCAR (namespace oscar)
── starting the copying pod on oscar-data
   replacing the volume's database (0 users)
── removing the volume's data
── copying /root/oscar-restore/data (oscar.db datafiles artifacts) to the volume
   counts as in /root/oscar-restore/data/../manifest.json
── loaded: {"users":44,"companies":44,"runs":17247,"schema_version":52}
── starting OSCAR again (1 replica)
deployment "oscar" successfully rolled out
```

- `replacing the volume's database (0 users)` is the empty database of step 4.
- `counts as in …manifest.json`: the users and companies copied are the
  backup's.
- `get deployment oscar` says `READY 1/1`.
- `/health` names the release of step 2, says `"compatibility_status":"tested"`
  and `"ok":true` for every check, then `HTTP 200`. A large database takes a
  few minutes to migrate at the first start. A line `no available server`
  above the answer is `curl` asking again while Traefik takes the new pod
  (section 6).

| What you see | Why, and what to do |
|---|---|
| *the volume holds a database with N users: nothing changed* | The database there already has accounts (section 7 was done here, or a load already ran). Run the load again with `--replace` at the end, to overwrite it with the backup's. |
| *the copy did not finish; OSCAR stays stopped* | The copy stopped half-way: the SSH connection was lost, or the disk is full (`df -h /var/lib/rancher`). Run the load again; add `--replace` if it now refuses for users. |
| *users: X in the volume, Y in …manifest.json* (or `companies`) | The folder is not that backup's data. Check the folder named in the load and the archive of step 1, then run the load again. |
| *the database copied does not pass its check* | The database in the folder is damaged. Check the archive again (step 1, `sha256sum -c`), extract it again, then run the load again. |
| *OSCAR is not ready yet* | The first start is still migrating the database: the `rollout status` that follows waits up to 15 minutes. Still not ready: `sudo kubectl -n oscar get pods` and `sudo kubectl -n oscar logs deploy/oscar --tail=50` say why. |
| `get deployment oscar` says `0/0` | OSCAR was stopped after the load, by a `kubectl scale --replicas=0` from another window: `sudo kubectl -n oscar scale deployment oscar --replicas=1`, then the `rollout status`, `get deployment` and `curl` lines again. |
| `curl`: *SSL certificate problem: self-signed certificate*, then `HTTP 000` | Traefik has no certificate yet; OSCAR may well be running. `curl -skS "https://$HOST/health"` asks OSCAR without checking the certificate (`-k`, for this test only): the JSON there means the data is in. Then the certificate: section 11, *Traefik's own certificate*. |
| `curl`: *Could not resolve host*, or *Connection refused* | The name does not point at this machine yet, or port 443 is closed (section 1). |

**6. Admin → *Server Config*.** Sign in with an administrator account of the
backup.
- **Max Concurrent Runs** is the VPS's: set it for this machine (section 7,
  *Parallel runs* only: the rest of section 7 is for a new OSCAR).
- **SMTP and Alerting: nothing to change.** They are the VPS's: the mail
  server, the alert recipients, how often an alert is sent again. The page
  shows the mail server as "saved from this page by an earlier version":
  it keeps working, and is changed as in section 7, *E-mail*. OSCAR's
  e-mails (sign-in links, access requests) work at once, and their links name
  `$HOST`. Alertmanager gets the same values at step 7.
- **Do not click *Apply alerting config***: it writes the VPS's file, which
  nothing reads here. From server 1.11.495 the page shows, on this machine,
  the commands of step 7 in its place.

**7. Monitoring**: section 8a, steps 1 to 5, step 1 first (the stack's
Alertmanager does not start without it). Its step 1 starts with a check of
the Secret; after this section the Secret is made *With Server Config's
values* (two command blocks on this machine, not the page's button), which gives
Alertmanager the values of step 6: the same alerts, to the same people, as on
the VPS, with nothing typed again. Its step 5 sends a test alert, which must
reach them.

**8. Check before anyone uses it.**
- Sign in as a tester or Test Manager; open a company's Test Config (its data
  file is read with the key).
- Run one scenario on the simulator (the credentials are read with the key,
  and a provider is reached).
- In Grafana (section 8a), *OSCAR · Overview* shows the run.
- The test alert of section 8a, step 5, reached the alert recipients.

**9. The name and the addresses.**
- **A real recovery:** point OSCAR's name (`oscar.uic.org`) at this machine,
  and use it as `HOST` in steps 4 and 5 and in section 8a. Links already sent
  keep working.
- **A test while the VPS still runs:** use a test name. This copy holds the
  providers' real endpoints and the testers' credentials. A run here reaches
  their systems from this machine's address: the providers that allow-list the
  VPS refuse it. A provider that renews an OAuth token by rotating it may
  sign the VPS out of it, until the tester saves the credentials there again.
  The e-mails this copy sends go to the real users, with links to the test
  name.
- **The simulator** knows the VPS's address only, on its host, in three
  places: its administration's `allow` lines, its trusted zone and its
  `SIM_TRUSTED_ADDRESSES`. Add this machine's address next to the VPS's, in
  all three ([OSCAR - OSDM Simulator](OSCAR%20-%20OSDM%20Simulator.md),
  section 7, *Another OSCAR server*; the VPS keeps its place). Without it,
  OSCAR's log here says *The simulator answered 403* every 30 s (its figures
  in Grafana and Admin → OSDM Simulator are refused), and from about a dozen
  runs at once some meet 429s. A test machine's address is removed at step 10.

**10. Clean up**, once the checks pass. The folder holds the key and every
password hash:

```bash
rm -rf --one-file-system ~/oscar-restore
```

A test machine that goes away: remove its address on the simulator's host
([OSCAR - OSDM Simulator](OSCAR%20-%20OSDM%20Simulator.md), section 7, the
end of *Another OSCAR server*).

On the VPS, record the restore drill for the Admin Dashboard
([Disaster Recovery](OSCAR%20-%20Disaster%20Recovery.md), section 5):
`/opt/OSCAR/OSCAR_Deploy/scripts/oscar-backup-status.sh drill`.

**What does not come with a backup:** Prometheus's figures, Loki's logs and
Grafana's users (made again at their first visit, as Editors from server
1.11.498: Explore included; as Viewers before, without it), and the VPS's
backup timer: this machine's backups are `oscar-data.sh save` (section 9).

## 7. First administrator, e-mail, parallel runs

| Paragraph | After section 6 (a new OSCAR) | After section 6a (from a backup) |
|---|---|---|
| First administrator | Do it | **Skip it**: the administrators came with the backup |
| E-mail | Do it | **Skip it**: the mail server came with the backup |
| Parallel runs | Do it | Do it (6a step 6) |

**First administrator (a new OSCAR only).** The first account of OSCAR's web
pages, with the *administrator* role: the person who signs in to OSCAR and
manages its companies and users. It is not a Kubernetes account: the cluster
needs none, root runs `sudo kubectl`. It is made with the bootstrap token of
step 5. After section 6a there is no such token (6a step 3 leaves it out):
this call would answer `HTTP 503`, there is nothing to remove, and you sign in
with an administrator of the backup.

First the password, on its own (it is not shown, nor kept in the shell's
history; at least 12 characters, upper and lower case, a digit). Paste this
line alone, type the password, then Enter:

```bash
read -rs -p 'Administrator password: ' ADMIN_PASSWORD; echo
```

Then:

```bash
HOST=oscar-test.example.org                          # ← yours: the machine's DNS name
BOOTSTRAP_TOKEN=PASTE_PLATFORM_BOOTSTRAP_TOKEN_HERE  # ← yours: PLATFORM_BOOTSTRAP_TOKEN of step 5
ADMIN_EMAIL=CHANGE-ME                                # ← yours: the administrator's real e-mail (its sign-in links go there)
jq -n --arg email "$ADMIN_EMAIL" --arg password "$ADMIN_PASSWORD" '{email: $email, password: $password, role: "administrator"}' \
  | curl -sS -w '\nHTTP %{http_code}\n' -X POST "https://$HOST/v1/auth/bootstrap/platform-user" \
      -H 'Content-Type: application/json' \
      -H "X-Platform-Bootstrap-Token: $BOOTSTRAP_TOKEN" \
      --data-binary @-
unset ADMIN_PASSWORD BOOTSTRAP_TOKEN
```

- `HTTP 201` and the account (`"role":"administrator"`): it is made. Sign in
  with it at `https://$HOST`, your phone at hand: an administrator's first
  sign-in sets up its second factor (a QR code to scan with an authenticator
  app, then its first code; server 1.11.578). A lost phone, and the command
  for the last administrator: *OSCAR - Server Admin Guide*, section 13.5.
- `HTTP 400`: the e-mail or the password does not meet the rules; the answer
  says which. Type the password again and rerun.
- `HTTP 409`: an administrator already exists (the route creates the first
  one only: invite the others from Admin → *Manage Users*), or that e-mail
  already has an account. The answer says which.
- `HTTP 401`: the token is not the one of step 5.
- `HTTP 503`: the Secret holds no bootstrap token (always the case after
  section 6a).

Then remove the token from the Secret, so it cannot be used again:

```bash
sudo kubectl -n oscar patch secret oscar-secrets --type=json \
  -p='[{"op":"remove","path":"/data/PLATFORM_BOOTSTRAP_TOKEN"}]'
sudo kubectl -n oscar rollout restart deployment/oscar
```

**E-mail.** People get into OSCAR by an e-mailed link, the first Test
Manager of a company included: without e-mail, nobody but the administrator
can sign in. The mail server is set here, on the machine (from server
1.11.565 Admin → *Server Config* shows it and does not change it): its
address and login in your overlay, its password in the Secret. Needed for a
new OSCAR; after section 6a only to change the mail server the VPS had.

Type the password, which is not shown (alone on its line, then Enter):

```bash
read -rs SMTP_PASS
```

Then, in the same session:

```bash
SMTP_HOST=smtp-relay.example.org            # ← yours: the mail server
SMTP_PORT=587                               # ← yours: 587, or 465 with SMTP_SECURE=true
SMTP_USER=CHANGE-ME                         # ← yours: the login your mail server gave
SMTP_FROM='OSCAR <noreply@example.org>'     # ← yours: a sender your mail server accepts
cd /opt/oscar
K=OSCAR_Deploy/kubernetes/overlays/site/kustomization.yaml
sed -i '/^      - SMTP_[A-Z]*=/d' "$K"
sed -i "s|^      - APP_URL=.*|&\n      - SMTP_HOST=$SMTP_HOST\n      - SMTP_PORT=$SMTP_PORT\n      - SMTP_USER=$SMTP_USER\n      - SMTP_FROM=$SMTP_FROM|" "$K"
grep -n "SMTP_" "$K"
sudo kubectl -n oscar patch secret oscar-secrets --type=merge -p "{\"data\":{\"SMTP_PASS\":\"$(printf %s "$SMTP_PASS" | base64 -w0)\"}}"
unset SMTP_PASS
sudo kubectl -n oscar apply -k OSCAR_Deploy/kubernetes/overlays/site
sudo kubectl -n oscar rollout restart deployment/oscar
sudo kubectl -n oscar rollout status deployment/oscar
```

`grep` shows the four lines under `literals:`. The restart fails a run in
progress: do this when none is. Then Admin → *Server Config*: the page says
"Set in the server's environment" and shows these values; **Send test
email**. The block can be run again with other values.

**Parallel runs.** Admin → *Server Config* → *Max Concurrent Runs*.
- Each run is a pod: Bruno takes 0.4 to 0.7 CPU while it starts (about 7 s
  of CPU), then about 0.25; k3s and containerd add the work of making and
  removing the pod.
- **About one per vCPU**: 6 on 6 vCPU, 8 on 8. Measured on 6 vCPU (#1150):
  20 and 10 at once filled the machine (up to 56 processes waiting for a
  CPU), OSCAR answered its health check after more than 10 s and stopped
  serving pages; 6 at once kept the load near 1.3 per CPU.
- The first start set it to 6. **A database moved from the VPS keeps the
  VPS's value** (section 6a of the Deployment Guide): set it again here.
- Watch it in Grafana (section 8a), *OSCAR · Kubernetes*: *Load per CPU*
  under about 1.5 and *CPU by run pod* tell whether to raise or lower it.

## 8. A test on the simulators

- Set up the companies or providers as on the VPS: their endpoint on the
  simulator, the credentials, then Test Config → a simulator reference
  ([OSCAR - OSDM Simulator](OSCAR%20-%20OSDM%20Simulator.md), section 5).
- **Tell the simulator this machine's address.** It trusts the production
  VPS's address only: add this machine's to `SIM_TRUSTED_ADDRESSES` and to
  nginx's `geo` block on the simulator's host (same document, section 7,
  "Trusting the OSCAR server's address"). Without it, a large batch meets the
  simulator's rate limits (429).
- During a batch, each running scenario is a pod, removed when it ends:

```bash
sudo kubectl -n oscar-runs get pods
```

- **What a run pod reaches on this machine, checked** (a minute; once a run
  has passed, so that the run image is on the machine):

```bash
cd /opt/oscar
IMAGE=$(sudo kubectl -n oscar get configmap oscar-dispatcher-settings -o jsonpath='{.data.RUN_IMAGE}')
ADDRESS=$(sudo kubectl get nodes -o jsonpath='{.items[0].status.addresses[?(@.type=="InternalIP")].address}')
sudo PROBE_IMAGE="$IMAGE" OSCAR_Deploy/kubernetes/ci/probe-run-network.sh node-check "$ADDRESS" 6443
```

  It takes about ten seconds. It prints the pod's tries, each with its
  time, then `closed`: a pod made as a run pod is got no answer from this
  machine's address on the Kubernetes API's port. `open`: run section 4's
  command, then this check again. `changing`: the pod's tries did not agree
  to the end; run the check again. *The probe pod did not run*: the image
  was not there within 90 seconds; run the check again.

- **A copy of the production data (section 6a) runs against the providers'
  real systems**: it holds their real endpoints and the testers' credentials,
  and the runs would go to them from an address they do not know. Read step 9
  of section 6a before running anything there.

## 8a. Monitoring

What the VPS's metrics overlay gives (`docker-compose.metrics.yml`), on this
machine:
- **Prometheus, Alertmanager and Grafana**: the chart kube-prometheus-stack 92.13.1,
  which k3s's own Helm controller installs (no `helm` to install);
- **Loki** for the logs, with the VPS's configuration, and **Grafana Alloy**
  to send them there;
- what OSCAR adds: the reading of `/metrics`, the VPS's alerts, and its
  dashboards.

It takes about 1.5 GB of memory. Prometheus keeps 15 days (8 GB at most);
Loki keeps the logs one year, as on the VPS (#1754; without a limit until
#1727). The period is `retention_period` in `OSCAR_Deploy/loki/loki-config.yaml`.
A cluster installed before applies the monitoring again, then restarts Loki,
which reads its file at its start (`sudo kubectl -n monitoring rollout restart
statefulset/loki`): ten minutes later Loki takes out what is older, and the
volume has the room back two hours after that (*OSCAR - Server Admin Guide*,
13.23).

**1. Alertmanager's configuration. Needed, before step 2.** Alertmanager
reads its configuration only from the Secret `oscar-alertmanager` in this
cluster. A backup brings Server Config's values, never that Secret: without
it, step 2's Alertmanager stays at *ContainerCreating* and no alert is sent.
The Secret holds the mail server's password, so you make it yourself, on this
machine. First see whether it is there; the table says what to do next.

**Is it there?**

```bash
sudo kubectl -n monitoring get secret oscar-alertmanager
```

| It prints | What to do |
|---|---|
| `oscar-alertmanager   Opaque   1   …` | It is there. See what it holds (just below). With your mail server and recipients, step 1 is done: go to step 2. After a change of *SMTP* or *Alerting* in Server Config, or if it holds other values, make it again *With Server Config's values* (that replaces it). |
| `Error from server (NotFound): secrets "oscar-alertmanager" not found`, or `namespaces "monitoring" not found` | It is not there. Make it *With Server Config's values* when Server Config's *SMTP* and *Alerting* sections are filled in (always after section 6a), else *By hand*. Then check again. |

**What it holds**, without the mail server's password:

```bash
sudo kubectl -n monitoring get secret oscar-alertmanager -o jsonpath='{.data.alertmanager\.yaml}' | base64 -d | grep -v smtp_auth_password
```

`smtp_smarthost` is the mail server and its port, and `to:` the recipients:
Server Config's values (Admin → *Server Config*), or what was typed in the
example for a Secret made *By hand*. With `SMTP_SECURE=true` the file also
holds `smtp_force_implicit_tls: true` (server 1.11.692): TLS from the first
byte on the port named. With port 465 and `SMTP_SECURE` not `true` it holds
`smtp_force_implicit_tls: false` (server 1.11.694): STARTTLS there too, as
OSCAR's own e-mails ask. A Secret an earlier server made for either does
not hold the line: make it again *With Server Config's values*. The chart's
Alertmanager (0.34.1) reads it.

**With Server Config's values**, when its *SMTP* and *Alerting* sections are
filled in (always after section 6a: they are the VPS's). Two command blocks,
run here as root, and never the page's *Apply alerting config* button, which
writes the VPS's file. OSCAR writes the file from those values, as on the
VPS, and you make it the Secret; the server itself gets no right on the
cluster. First the namespace:

```bash
cd /opt/oscar
sudo kubectl apply -f OSCAR_Deploy/kubernetes/monitoring/stack/namespace.yaml
```

Then the Secret. These lines are the same the first time and after every
change of the mail server (section 7, *E-mail*) or of *Alerting* in Server
Config; from server 1.11.495 the page
shows them too, at the end of its *Alerting* section:

```bash
umask 077
sudo kubectl -n oscar exec deploy/oscar -c oscar -- node --no-warnings -e "console.log = console.error; process.stdout.write(require('/app/src/utils/alertmanagerConfig').renderConfig())" > ~/alertmanager.yaml \
  && sudo kubectl -n monitoring create secret generic oscar-alertmanager --from-file=alertmanager.yaml="$HOME/alertmanager.yaml" --dry-run=client -o yaml | sudo kubectl apply -f -
shred -u ~/alertmanager.yaml
```

When it works, it prints `secret/oscar-alertmanager created` the first time
and `secret/oscar-alertmanager configured` after a change. Alertmanager reads
a change within a minute. After section 6a it works the first time: the mail
server and the recipients came with the backup.

`~/alertmanager.yaml` is a temporary file: the block's last line deletes it,
so afterwards it is not there (nano opens it empty). The configuration lives
in the Secret: *Is it there?* and *What it holds* above show it.

| If it prints instead | What it means, what to do |
|---|---|
| A warning about a missing annotation, then `configured` | The Secret was made by an earlier version of this step. Harmless, shown once. |
| `SMTP_HOST is empty` or `ALERT_RECIPIENTS is empty` | Server Config has no mail server or no alert recipient yet: a new OSCAR only, never after 6a. Fill it in, save, then run the block again. Nothing was created. |
| `namespaces "monitoring" not found` | The namespace block above was not run. Run it, then this block again. |
| `deployments.apps "oscar" not found`, or `container not found` | OSCAR is not running. `sudo kubectl -n oscar get pods` must show `1/1` first. |

Good to know:
- **The weekly test e-mail** (from server 1.11.657, #1655). The chart's
  `Watchdog` is an alert that always fires. The file mails it once a week, on
  Monday between 08:00 and 09:00 UTC, to the alert recipients:
  `[OSCAR FIRING] Watchdog`, by the path every alert takes. A Monday without
  it says that alerts may not arrive (*The alert chain*, below). The chart's
  `InfoInhibitor` and its "info" alerts go to no one.
- **A Secret made from an earlier server** keeps what that server wrote: from
  1.11.494 to 1.11.656 the `Watchdog` goes to no one (no weekly e-mail);
  before 1.11.494 it is mailed every 4 hours. Run the block above once on
  server 1.11.657 or later to get the weekly e-mail. A Secret made *By hand*:
  take the weekly route and the `time_intervals` block of the example.
- *Apply alerting config* on that page writes the VPS's file: never needed
  here, and never clicked (from server 1.11.495 the page shows this block in
  its place).

**By hand**, *instead of* the way above, never after it: when Server Config
has no mail server. Fill in the mail server and the administrators' address
in the example, then:

```bash
cd /opt/oscar
sudo kubectl apply -f OSCAR_Deploy/kubernetes/monitoring/stack/namespace.yaml
cp OSCAR_Deploy/kubernetes/monitoring/alertmanager.yaml.example ~/alertmanager.yaml
nano ~/alertmanager.yaml
sudo kubectl -n monitoring create secret generic oscar-alertmanager --from-file=alertmanager.yaml="$HOME/alertmanager.yaml"
shred -u ~/alertmanager.yaml
```

It prints `secret/oscar-alertmanager created`. *already exists* means the
Secret is there already (*Is it there?* above): this block does not replace
it.

**2. The stack**, in a copy of its own with your name (`monitoring/site`,
which git leaves alone), as for OSCAR in section 6: change only the `HOST=`
line; `oscar.example.org` is the name written in the stack's files (Grafana's
domain, its address and its Ingress), which `sed` replaces:

```bash
HOST=oscar-test.example.org     # ← yours: the machine's DNS name
cd /opt/oscar
cp -r OSCAR_Deploy/kubernetes/monitoring/stack OSCAR_Deploy/kubernetes/monitoring/site
sed -i "s/oscar.example.org/$HOST/g" OSCAR_Deploy/kubernetes/monitoring/site/kube-prometheus-stack.yaml OSCAR_Deploy/kubernetes/monitoring/site/grafana-ingress.yaml
grep -rn "example.org" OSCAR_Deploy/kubernetes/monitoring/site
sudo kubectl apply -k OSCAR_Deploy/kubernetes/monitoring/site
```

The `grep` prints nothing when every name was replaced. `monitoring/site`
there already, from an earlier attempt: remove it first
(`rm -rf OSCAR_Deploy/kubernetes/monitoring/site`), or `cp` puts the copy
inside it.

**3. What OSCAR adds**, once the chart is in (a few minutes: the first loop
waits for it):

```bash
until sudo kubectl -n monitoring get deployment kube-prometheus-stack-operator > /dev/null 2>&1; do sleep 5; done
sudo kubectl -n monitoring rollout status deployment/kube-prometheus-stack-operator --timeout=600s
sudo kubectl -n oscar get secret oscar-metrics > /dev/null 2>&1 || sudo kubectl -n oscar get secret oscar-secrets -o jsonpath='{.data.METRICS_TOKEN}' | base64 -d | sudo kubectl -n oscar create secret generic oscar-metrics --from-file=METRICS_TOKEN=/dev/stdin
sudo kubectl apply -k OSCAR_Deploy/kubernetes/monitoring/oscar
sudo kubectl -n monitoring get pods
```

The third line copies the token `/metrics` asks for into a Secret of its own,
`oscar-metrics`, which is the one Prometheus is pointed at (#1479): it holds
that token and nothing else of OSCAR. It does nothing when the Secret is
there. If you ever change `METRICS_TOKEN` in `oscar-secrets`, delete
`oscar-metrics` and run that line again: the two must hold the same token, or
Prometheus gets 404 from `/metrics`.

A minute later, to see that Prometheus reads OSCAR's metrics with that token
(#1517):

```bash
sudo kubectl -n monitoring exec prometheus-kube-prometheus-stack-prometheus-0 -c prometheus -- promtool query instant http://localhost:9090 'up{job="oscar-server"}'
```

- One line ending `=> 1 @[…]`: Prometheus reads OSCAR.
- `=> 0`: it asks OSCAR's pod and gets no metrics. The two Secrets do not
  hold the same token (above), or OSCAR is not running
  (`sudo kubectl -n oscar get pods`).
- No line at all: Prometheus has not read OSCAR yet. Ask again in a minute.
- The command is `promtool`, which the Prometheus image holds: it has
  neither `curl` nor `wget`.

**4. Grafana.** Sign in to OSCAR as an administrator, then Admin →
*Dashboard* → *Grafana* (`https://oscar-test.example.org/grafana/`). As on
the VPS, Traefik asks OSCAR who is signed in before each request, and only an
administrator gets through. Not signed in, or the session ended (it lasts
8 hours): Traefik opens OSCAR's sign-in page, which comes back to Grafana
once signed in. Signed in, but not an administrator: *Forbidden* (#1199;
before, OSCAR's answer showed as `{"status":401,…}`). The dashboards:
- *OSCAR · Overview*, *OSCAR · Logs*, *OSDM Simulator*: the VPS's;
- *OSCAR · Kubernetes*: each run's memory and CPU, the runs stopped for
  memory, the runs' quota, OSCAR's pods, the machine;
- the chart's own *Kubernetes / …* dashboards, for any pod.

What differs from the VPS:
- **A run is a pod.** The *run processes* figures of *OSCAR · Overview* stay
  at 0 here; *OSCAR · Kubernetes* has them. Prometheus reads every 15 s, so a
  run shorter than that may not show.
- **A run's own output is not in Loki.** It is test data, which OSCAR keeps
  with the run, encrypted; Loki has no access control. Loki holds the logs of
  OSCAR's pods (the server and the dispatcher).
- **Alerts.** The VPS's, two more for the run pods (`OscarRunPodNearMemoryLimit`,
  `OscarRunPodOutOfMemory`: raise `RUN_MEMORY_LIMIT`), and the chart's own
  (a pod that does not start, the disk, the memory). The mail comes from the
  Secret of step 1: after a change in Server Config, run step 1's lines
  again. A Secret made by hand: edit a copy of the example again, then
  `sudo kubectl -n monitoring create secret generic oscar-alertmanager --from-file=alertmanager.yaml="$HOME/alertmanager.yaml" --dry-run=client -o yaml | sudo kubectl apply -f -`.
- **The alert chain** (#1655). The chart reads Prometheus and Alertmanager
  itself and watches them with its own rules, mailed like any alert:
  `AlertmanagerFailedToSendAlerts` (an alert e-mail was not delivered),
  `AlertmanagerFailedReload` (Alertmanager refused its configuration),
  `PrometheusErrorSendingAlertsToAnyAlertmanager` and
  `PrometheusNotConnectedToAlertmanagers` (Prometheus cannot hand its alerts
  over), `PrometheusRuleFailures` (a rule cannot be evaluated), and
  `TargetDown` (Alertmanager or Loki stops answering). The VPS's own group
  for it, `oscar.alert-chain`, is not installed here. Nor is
  `oscar.host-check`, the group of the daily check of a Docker host
  (*Server Admin Guide*, 13.15), nor `oscar.run-destinations`, which reads
  one of that check's lines (13.19), nor `oscar.host-sessions`, the e-mail for
  each session opened over SSH on a Docker host (13.25): a cluster has no
  such check, and the script that reads the sessions is not installed on this
  machine. Its sessions are read by hand, as on the simulator's host
  (*OSCAR - Server Hardening*, 3.7). Prometheus reads
  Loki's own figures (job `loki`). Alloy, which a Docker host's Prometheus
  reads, shows its figures to its own pod only here: the chart's
  `KubePodNotReady` and `KubePodCrashLooping` watch its pod. These alerts
  travel by the chain they watch: while it is broken they show on
  Prometheus's page (next point), and the weekly `Watchdog` e-mail of step 1
  does not come.
- **Prometheus's and Alertmanager's pages are not published.** To look at
  them: `sudo kubectl -n monitoring port-forward service/kube-prometheus-stack-prometheus 9090`
  on the machine, `ssh -L 9090:localhost:9090 <machine>` from your PC, then
  `http://localhost:9090`.
- **Who reaches what.** Only Traefik reaches Grafana, and neither OSCAR's pods
  nor the run pods reach Grafana, Prometheus, Alertmanager or Loki (network
  policies). The machine's exporter listens on port 9100 of the host, and
  answers Prometheus's account only.

**5. A test alert**, to see the e-mail arrive. Step 3's `get pods` must show
`alertmanager-kube-prometheus-stack-alertmanager-0` `2/2 Running` first.

```bash
sudo kubectl -n monitoring exec statefulset/alertmanager-kube-prometheus-stack-alertmanager -c alertmanager -- amtool alert add alertname=OscarTestAlert severity=critical --annotation=summary='Test alert from this machine' --alertmanager.url=http://localhost:9093
```

- Within a minute every *Alert Recipient* of Server Config gets
  `[OSCAR FIRING] OscarTestAlert`, and 5 to 10 minutes later
  `[OSCAR RESOLVED] OscarTestAlert`.
- No e-mail after 2 minutes:
  `sudo kubectl -n monitoring logs statefulset/alertmanager-kube-prometheus-stack-alertmanager -c alertmanager --tail=20`
  gives the mail server's answer (a wrong password, a sender the relay does
  not accept, a recipient refused). Correct it in Server Config, run step 1's
  lines again, wait a minute, then send the test alert again. *Send Test
  Email* on that page checks the same mail server from OSCAR.

## 9. Looking after it

On a managed cluster the provider does part of this. Here it is yours.

### A new OSCAR release

When you choose, with no run going: OSCAR stops while its new pod starts,
about a minute. The VPS's deployment by the promotion does not apply here. The files and the images of
one release, then the monitoring of the same release. Each block starts again
from the release's own files, as 6a step 4 does, so a change in them comes
along by itself, and a block can be run again after a mistake.

**1. What is yours in OSCAR's overlay**, before it is made again:

```bash
cd /opt/oscar
diff -r OSCAR_Deploy/kubernetes/overlays/k3s OSCAR_Deploy/kubernetes/overlays/site
```

It shows your name, the release and, if your choice is not the overlay's,
kept run pods (`RUN_KEPT_PODS`, below: the overlay has them on from release
2026.736, off before), nothing else. Any other line is a change of yours:
make it again in `overlays/site` after the next block, then run its `apply`
again.

**2. OSCAR, on the new release:**

```bash
HOST=oscar-test.example.org     # ← yours: this machine's DNS name
RELEASE=release-YYYY.NNN        # ← yours: the release to move to
KEPT_PODS=on                    # ← yours: on keeps a run pod for a batch, off gives each run a pod (Kept run pods, below)
cd /opt/oscar
git fetch --tags origin
git checkout "$RELEASE"
sudo OSCAR_Deploy/kubernetes/apply-runs.sh
rm -rf OSCAR_Deploy/kubernetes/overlays/site
cp -r OSCAR_Deploy/kubernetes/overlays/k3s OSCAR_Deploy/kubernetes/overlays/site
sed -i "s/oscar.example.org/$HOST/g" OSCAR_Deploy/kubernetes/overlays/site/kustomization.yaml OSCAR_Deploy/kubernetes/overlays/site/ingress.yaml
sed -i "s/release-[0-9]*\.[0-9]*/$RELEASE/" OSCAR_Deploy/kubernetes/overlays/site/kustomization.yaml
sed -i "s/RUN_KEPT_PODS=o[nf]*/RUN_KEPT_PODS=$KEPT_PODS/" OSCAR_Deploy/kubernetes/overlays/site/kustomization.yaml
grep -n "release-\|$HOST\|RUN_KEPT_PODS=" OSCAR_Deploy/kubernetes/overlays/site/kustomization.yaml OSCAR_Deploy/kubernetes/overlays/site/ingress.yaml
sudo kubectl -n oscar apply -k OSCAR_Deploy/kubernetes/overlays/site
sudo kubectl -n oscar rollout status deployment/oscar --timeout=600s
curl -sS --retry 5 --retry-delay 3 -w '\nHTTP %{http_code}\n' "https://$HOST/health"
```

- `RELEASE`: a tag of the
  [releases](https://github.com/TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner/releases).
  Its images are published a few minutes after it (GitHub Actions,
  *Publish · cluster images to GHCR*).
- `git checkout` says *detached HEAD*: normal. A checkout that followed `main`
  (sections 2 to 6) moves to the tag the same way, and takes its releases by
  tag from then on.
- `apply-runs.sh`: the runs' namespace of the release, made before OSCAR's
  pods start, because it holds the dispatcher's rights and a release may
  change them (2026.629: the dispatcher removes its runs' Secrets by label,
  `deletecollection`, and no longer lists them; without it, the dispatcher's
  log says `leftovers not removed` at each start. 2026.736: it watches its
  runs' pods; without it the runs go on, the pods listed once a second as
  before, and its log says `the pods cannot be watched` once). What did not
  move prints `unchanged`. The script also keeps this machine's own address closed to the
  run pods (section 4; #1502): **a machine installed before it gets that the
  first time this block is run**, and `networkpolicy.networking.k8s.io/oscar-run
  configured` is printed then. A release from before December 2026 has no
  such script: `sudo kubectl apply -k OSCAR_Deploy/kubernetes/runs` there.
- `KEPT_PODS`: the overlay has kept run pods on from release 2026.736
  (#1727), and the block is printed with that answer. **A machine that ran
  with `off` and takes the block as printed moves to `on`**: write `off` to
  stay as you were. With `on`, `RELEASE` is 2026.638 or later.
- The `grep` shows your release twice (`newTag`, `RUN_IMAGE`) and your name
  three times, as in 6a step 4, and `RUN_KEPT_PODS` with your choice.
  `YYYY` there means `RELEASE` was not changed. A release from before
  2026.589 has no `RUN_KEPT_PODS` line: nothing to show.
- `rollout status` ends with *successfully rolled out*. *0 of 1 updated
  replicas*, then *exceeded its progress deadline*, with `ImagePullBackOff` in
  `sudo kubectl -n oscar get pods`: the release's images are not published
  yet, or `RELEASE` is wrong. Once they are, the pod starts by itself: run
  `rollout status` again.
- `/health` names the new release and says `"compatibility_status":
  "tested"`, then `HTTP 200`. A line `no available server` above it: the
  rollout ends the second the new pod is ready, Traefik takes that pod a
  moment later, and `curl` asked in between, then again (`--retry`: five
  times, 3 s apart; #1517). `HTTP 503` as the last line: section 11.

**3. The monitoring of the same release**, once section 8a is done (8a steps
2 and 3 again, from the release's files):

```bash
HOST=oscar-test.example.org     # ← yours: this machine's DNS name
cd /opt/oscar
rm -rf OSCAR_Deploy/kubernetes/monitoring/site
cp -r OSCAR_Deploy/kubernetes/monitoring/stack OSCAR_Deploy/kubernetes/monitoring/site
sed -i "s/oscar.example.org/$HOST/g" OSCAR_Deploy/kubernetes/monitoring/site/kube-prometheus-stack.yaml OSCAR_Deploy/kubernetes/monitoring/site/grafana-ingress.yaml
grep -rn "example.org" OSCAR_Deploy/kubernetes/monitoring/site
sudo kubectl apply -k OSCAR_Deploy/kubernetes/monitoring/site
sudo kubectl -n oscar get secret oscar-metrics > /dev/null 2>&1 || sudo kubectl -n oscar get secret oscar-secrets -o jsonpath='{.data.METRICS_TOKEN}' | base64 -d | sudo kubectl -n oscar create secret generic oscar-metrics --from-file=METRICS_TOKEN=/dev/stdin
sudo kubectl apply -k OSCAR_Deploy/kubernetes/monitoring/oscar
```

- The `grep` prints nothing.
- The line with `oscar-metrics` makes the Secret Prometheus reads the metrics
  token from (8a step 3) when it is not there yet: an installation made
  before it existed gets it here, once.
- What did not move prints `unchanged`. A new chart `version` is installed by
  k3s within minutes; new dashboards and alert rules come with
  `monitoring/oscar`.
- Alertmanager's Secret is not in these files: it stays as 8a step 1 made it.
  **The first time the machine moves to server 1.11.657 or later, run 8a
  step 1's block *With Server Config's values* once** (the one that ends
  with `shred`): the Secret then mails the chart's `Watchdog` once a
  week, the test of the alert chain (#1655). Until then nothing changes.
- `sudo kubectl -n monitoring get pods`, read just after the block, shows the
  pods as they were. k3s applies a changed chart within minutes
  (`sudo kubectl get jobs -A | grep helm`: `Complete` for
  `helm-install-kube-prometheus-stack`), and a pod whose definition did not
  change is not made again.

Then, a minute later, the check of 8a step 3: does Prometheus read OSCAR's
new pod?

```bash
sudo kubectl -n monitoring exec prometheus-kube-prometheus-stack-prometheus-0 -c prometheus -- promtool query instant http://localhost:9090 'up{job="oscar-server"}'
```

One line that names OSCAR's pod (`pod="oscar-…"`) and ends `=> 1 @[…]`.

### Kept run pods

On in this guide's overlay from release 2026.736 (#1727): the maintainer's
choice for k3s on one machine, from the campaigns on the test machine's etcd
(22 to 32 runs a minute with kept pods, 15 with a pod for each run: the
figures are at the end of this section). Off everywhere else: OSCAR's base
settings and the Kubernetes and OpenShift overlays leave it off, and a Docker
host has no run pod.

With `RUN_KEPT_PODS=on`, the runs of one batch go one after
another to a pod kept for that batch, instead of a pod each (#1309). On the
test machine, about 8 s of a run's 30 s were its pod's making and removal
(#1312): a kept pod pays them once for its batch. The runs, their checks and
their reports are the same.

What it keeps to:

- A pod serves one batch: one user, one company or provider. It takes at
  most 20 runs, waits 30 s at most for its batch's next run, and stops as
  soon as the batch has nothing left.
- Each run starts clean: a folder and a home of its own, the run's
  credentials only. A process a run leaves behind ends the pod.
- A call the pod's program never makes stops the pod and every pod of its
  company, and fires the critical alert `OscarKeptPodProtocolFault`:
  something in that pod read its secret. Look at that company's last runs
  before you go on.
- A run's end is taken only with a value the server gave the pod's program
  for that run (#1476, server 1.11.597). The program keeps it to itself:
  nothing a run starts is given it, and in the run image no process of a run
  can read the program's inputs or memory. **The run image and the server
  must be of the same release**: a run image older than 1.11.597 sends no
  value, and its batch's second run stops the pods of its company (alert
  `OscarKeptPodProtocolFault`). The release block of this section sets both
  together.
- An intrusion, another endpoint or new credentials stop the pods concerned.
- A run alone, not in a batch, keeps a pod of its own.
- A pod that took a run and writes no line within 3 minutes is given up, and
  the run reads *Run not finished* (Server Config → *Run Pod First Line
  Limit*, #1336). It holds for a pod of one run too, and whatever the *Silent
  Run Limit* says: on the test machine a kept pod stalled before Bruno, and
  with that limit off (production's setting) its run held a slot for an hour.

**To switch it off, or on again,** with no run going (OSCAR restarts, about
a minute):

```bash
KEPT_PODS=off                   # ← yours: off, or on to go back
cd /opt/oscar
GOING=$(sudo kubectl -n oscar exec deploy/oscar -c oscar -- node --no-warnings -e 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync("/app/data/oscar.db", { readOnly: true }); process.stdout.write(String(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE status IN (?, ?)").get("QUEUED", "RUNNING").n));')
if [ "$GOING" != "0" ]; then echo "STOP: '$GOING' runs are still queued or running. Nothing was changed."; else
  sed -i "s/RUN_KEPT_PODS=o[nf]*/RUN_KEPT_PODS=$KEPT_PODS/" OSCAR_Deploy/kubernetes/overlays/site/kustomization.yaml
  grep -n "RUN_KEPT_PODS=" OSCAR_Deploy/kubernetes/overlays/site/kustomization.yaml
  sudo kubectl -n oscar apply -k OSCAR_Deploy/kubernetes/overlays/site
  sudo kubectl -n oscar rollout status deployment/oscar --timeout=600s
  sudo kubectl -n oscar exec deploy/oscar -c oscar -- printenv RUN_KEPT_PODS
fi
```

- `STOP` changes nothing: wait for the runs to end, then run it again.
- The `grep` and `printenv` show your choice. A `grep` that shows nothing:
  the overlay was made from a release before 2026.589. Move to a newer one
  first (the release block above).
- The release block asks for it again (`KEPT_PODS`): give the same answer,
  or the new release takes the block's (`on` as printed).

**What to watch**, in Grafana's *OSCAR · Overview* (8a):

- *Kept run pods*: the pods by state; the runs handed `again` (each saved a
  pod's start) or `first`; why pods were given up (`batch-done`, `idle` and
  `max-runs` are the usual ends; `abnormal-end` a run that did not end with
  Bruno's 0 or 1).
- *Run pods*: the time for a run's pod to start falls near 0 for a run
  handed again.
- *A run's time, step by step*: `job` and `pod` near 0, `end` short.

A run whose pod was given up under it reads *Run not finished*, never as the
provider's failure. To compare, run the same batch with `off`, then `on`,
one right after the other. Each campaign below is 939 runs on six simulators,
measured at the time 95 % of them had ended.

On the test machine:
- **On kine/SQLite (2026-11-18):** kept pods gave no gain, 23.5 runs a
  minute off and 22.7 on. The CPU was the limit, Bruno's start above all,
  not the making of pods.
- **On etcd (2026-11-19):** 14.9 runs a minute off and 28.6 on. A pod for
  each run made etcd write, and its disk waited (14,558 slow-request
  warnings off, 559 on).
- **With 2026.593's fixes:** 32.3 runs a minute on, and all 939 runs
  completed.

Two identical campaigns on a shared VPS can still differ by a third: three
campaigns of one setting gave 22 to 32 runs a minute.
[OSCAR - Kubernetes run campaigns](OSCAR%20-%20Kubernetes%20run%20campaigns.md)
has every campaign, what each one found, and the read-only scripts that read
a campaign.

### The node's inotify limit (a machine installed before #1336)

Section 3 now raises the machine's inotify instances from Ubuntu's 128 to
8192. On a machine installed before, a campaign may cut run pods' logs:
OSCAR's log then shows `failed to create fsnotify watcher: too many open
files` in a line of a pod. The dispatcher reads the log again, so no line is
lost, but the limit is too low for a node running OSCAR's runs. It takes
effect at once, with nothing restarted:

```bash
cd /opt/oscar
sysctl fs.inotify.max_user_instances
sudo cp OSCAR_Deploy/kubernetes/k3s/sysctl-oscar.conf /etc/sysctl.d/90-oscar-k3s.conf
sudo sysctl --system > /dev/null
sysctl fs.inotify.max_user_instances
```

The first `sysctl` shows the value before (`128` on Ubuntu), the last
`8192`. The file is read again at every boot. If the last shows another
value, a line of `/etc/sysctl.conf` sets the same key and wins: remove it as
section 3 says, then run the block again.

### k3s on etcd (a machine installed before #1271)

A machine installed with this guide before #1271 keeps k3s's state in kine
over SQLite, k3s's default. Under a batch, kine's clean-up of old versions did
not finish in time and k3s stopped:
- its journal shows `Slow SQL` lines, then `level=fatal msg="Transaction
  commit failed"`;
- the runs going froze for about two minutes, new runs failed, and a run
  whose token expired meanwhile read `TOKEN_AUTH_ERROR`.

k3s converts such a machine itself, at the first start that reads
`cluster-init`. It copies the cluster's content into etcd and renames
`server/db/state.db` to `state.db.migrated`. OSCAR's own data is not in it
and does not move. Nothing is lost, but k3s stops for about a minute: no run
must be going.

**1. Look first** (reads only):

```bash
sudo ls /var/lib/rancher/k3s/server/db/
sudo du -sh /var/lib/rancher/k3s/server
df -h /root
grep -n 'cluster-init' /etc/rancher/k3s/config.yaml || echo "not on etcd yet"
```

- `ls` shows `state.db` and no `etcd`: on SQLite, go on. It shows `etcd`:
  already converted, nothing to do.
- `df` must show more free space than `du` shows: step 2 keeps a copy.
- Check the disk as section 3 does (`fio`), while no batch runs.

**2. Convert**, with no run going. A copy of k3s's state is kept first: it
holds the cluster's keys, so it is root's only.

```bash
HOST=oscar-test.example.org     # ← yours: this machine's DNS name
cd /opt/oscar
GOING=$(sudo kubectl -n oscar exec deploy/oscar -c oscar -- node --no-warnings -e 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync("/app/data/oscar.db", { readOnly: true }); process.stdout.write(String(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE status IN (?, ?)").get("QUEUED", "RUNNING").n));')
if [ "$GOING" != "0" ]; then echo "STOP: '$GOING' runs are still queued or running. Nothing was changed."; else
  sudo systemctl stop k3s
  sudo sh -c 'umask 077; tar -C /var/lib/rancher/k3s -czf /root/k3s-server-before-etcd.tar.gz server'
  grep -q '^cluster-init:' /etc/rancher/k3s/config.yaml || echo 'cluster-init: true' | sudo tee -a /etc/rancher/k3s/config.yaml
  sudo systemctl start k3s
  for _ in $(seq 1 90); do sudo kubectl get --raw /readyz > /dev/null 2>&1 && break; sleep 2; done
  sudo kubectl wait node --all --for=condition=Ready --timeout=180s
  sudo ls /var/lib/rancher/k3s/server/db/
  echo "keys copied: $(sudo journalctl -u k3s --since -15min | grep -c 'Migrating etcd key')"
  sudo kubectl get nodes
  sudo k3s etcd-snapshot ls
  sudo kubectl -n oscar rollout status deployment/oscar --timeout=600s
  curl -sS --retry 5 --retry-delay 3 -w '\nHTTP %{http_code}\n' "https://$HOST/health"
fi
```

What you should see:
- **`ls`:** `etcd` and `state.db.migrated`, no `state.db`.
- **`keys copied`:** a few hundred to a few thousand.
- **`get nodes`:** `Ready`. `ROLES` reads `control-plane,etcd`, or
  `control-plane` alone for a moment: k3s adds the etcd role a little after
  its start.
- **`etcd-snapshot ls`:** a list, maybe empty (k3s makes the first snapshot
  at the next 00:00 or 12:00), and no error. It answers on etcd only. Lines
  `WARN[0000] Unknown flag --… found in config.yaml, skipping` come
  first, one for each server setting of `config.yaml`: they are expected,
  this command reads that file and leaves out what is not its own.
- **`/health`:** `HTTP 200`. A line `no available server` above it is `curl`
  asking again while Traefik takes the pod (section 6).

OSCAR's pods kept running while k3s was stopped: none restarts.

**If k3s does not come back** (`get nodes` refused after a few minutes), go
back to SQLite from the copy:

```bash
sudo systemctl stop k3s
sudo sed -i '/^cluster-init:/d' /etc/rancher/k3s/config.yaml
sudo rm -rf /var/lib/rancher/k3s/server
sudo tar -C /var/lib/rancher/k3s -xzf /root/k3s-server-before-etcd.tar.gz
sudo systemctl start k3s
```

Then send `sudo journalctl -u k3s --since -30min | tail -n 80`.

**3. Check under a batch.** Run a campaign as usual. Afterwards:

```bash
systemctl show k3s -p NRestarts
sudo journalctl -u k3s --since -3h | grep -c 'Slow SQL'
sudo journalctl -u k3s --since -3h | grep -ciE 'slow fdatasync|apply request took too long'
```

- **`NRestarts`:** the same as before the batch.
- **`Slow SQL`:** 0, since kine is gone.
- **etcd's own warnings:** a few are harmless. Many, during the batch,
  mean the disk is slow for etcd (section 3's check).

**4. A few days later**, once all is well, remove the copy and the old file:

```bash
sudo rm -f /root/k3s-server-before-etcd.tar.gz /var/lib/rancher/k3s/server/db/state.db.migrated /var/lib/rancher/k3s/server/db/state.db-wal /var/lib/rancher/k3s/server/db/state.db-shm
```

The copy holds the cluster's keys: do not leave it on the machine.

### The CIS benchmark and Kubescape (#1438)

The CI runs both on every change of the Kubernetes files: kube-bench (the CIS
benchmark of k3s) on a k3s installed as this guide installs it, Kubescape
(NSA and MITRE frameworks) on the manifests, and Trivy on the same manifests
and on the three Dockerfiles (#1453). A finding fails the CI unless
[`scans/accepted.json`](../../OSCAR_Deploy/kubernetes/scans/accepted.json)
accepts it, with its reason. To run them on this machine (both pinned, their
downloads checked):

```bash
mkdir -p /tmp/oscar-scans && cd /tmp/oscar-scans
curl -fsSLO https://github.com/aquasecurity/kube-bench/releases/download/v0.16.0/kube-bench_0.16.0_linux_amd64.tar.gz
echo "82dbc7e598740dc9344d41f8ad0b8210d57c4c00bdb2c5f1d8a69a2b98baddcf  kube-bench_0.16.0_linux_amd64.tar.gz" | sha256sum -c -
mkdir -p kube-bench && tar -xzf kube-bench_0.16.0_linux_amd64.tar.gz -C kube-bench
(cd kube-bench && sudo ./kube-bench run --config-dir cfg --config cfg/config.yaml --benchmark k3s-cis-1.9) | grep -E '^\[FAIL\]|^== Summary total' -A4
```

```bash
cd /tmp/oscar-scans
curl -fsSLO https://github.com/kubescape/kubescape/releases/download/v4.0.17/kubescape_4.0.17_linux_amd64.tar.gz
echo "9ed580e7c9b1e2e5b8f0adcfdf2bf2fd8856e7297125fc9aa10cdcb97813a4fa  kubescape_4.0.17_linux_amd64.tar.gz" | sha256sum -c -
mkdir -p kubescape && tar -xzf kubescape_4.0.17_linux_amd64.tar.gz -C kubescape
sudo KUBECONFIG=/etc/rancher/k3s/k3s.yaml "$(find kubescape -type f -name kubescape | head -n 1)" scan framework nsa,mitre --include-namespaces oscar,oscar-runs,monitoring
```

Each `sha256sum` line ends `OK`. What kube-bench may fail, and why it is
accepted (`accepted.json` has the full text):

- **1.2.23** (etcd certificate arguments) on a machine moved to etcd in
  *k3s on etcd* below: the benchmark reads the first start of the API server
  in k3s's log, which was on SQLite. k3s sets both arguments on etcd; the CI
  checks the current start names them.
- **5.1.6** (tokens mounted only where needed): k3s's own pods (CoreDNS,
  Traefik, metrics-server, the volume provisioner) need theirs, and k3s writes
  their manifests. OSCAR's pods are Kubescape's to check: only the dispatcher
  and Alloy mount one.

Its `[WARN]` lines are the benchmark's manual checks. Any other `[FAIL]`:
compare with the CI's last run of *k3s on one machine* (its step *kube-bench*);
a machine installed before #1438 needs the two settings of section 3 first:

```bash
cd /opt/oscar
sudo install -D -m 0644 OSCAR_Deploy/kubernetes/k3s/cert-permissions.conf /etc/systemd/system/k3s.service.d/oscar-cert-permissions.conf
sudo systemctl daemon-reload
sudo find /var/lib/rancher/k3s/server/tls -name '*.crt' -exec chmod 600 {} +
for ns in $(sudo kubectl get namespaces -o name); do sudo kubectl -n "${ns#namespace/}" patch serviceaccount default -p '{"automountServiceAccountToken": false}'; done
```

The `find` closes the certificates now; the drop-in does it after each
start of k3s from then on. Nothing restarts.

### The pods' resolvers (a machine installed before #1545)

A machine set up with section 3's earlier pair, `1.1.1.1 9.9.9.9`, still
has it. When one of the pods' resolvers refuses this machine, CoreDNS, which
sends each query to one of them at random, fails a share of the runs' name
lookups and logs nothing. The same scenarios pass on another server, and here:
- a run is refused before it starts: *could not be resolved (ENOTFOUND, 3
  tries)*; before 1.11.614 it read *resolves to a private, loopback or
  link-local address*, which it is not;
- or a run ends FAILED with every check passed, its first requests in error
  (`getaddrinfo EAI_AGAIN`, `ENOTFOUND`): Bruno ends with 1 when a request
  cannot be sent.

What the pods are given, then 30 lookups of a provider's name from OSCAR's
pod:

```bash
PROVIDER_HOST=osdm.provider.example   # ← yours: a provider's host name, from API Config
grep nameserver /etc/rancher/k3s/resolv.conf
sudo kubectl -n oscar exec deploy/oscar -c oscar -- node -e 'const dns=require("node:dns").promises;(async()=>{const h=process.argv[1],c={};for(let i=0;i<30;i++){let k;try{k=(await dns.lookup(h,{all:true})).map(a=>a.address).join("+")}catch(e){k=e.code}c[k]=(c[k]||0)+1;await new Promise(r=>setTimeout(r,300))}console.log(h,JSON.stringify(c))})()' "$PROVIDER_HOST"
```

One count, of the provider's address: nothing to do. A count of `ENOTFOUND`
or `EAI_AGAIN` beside it: run section 3's check of each resolver with the
ones `grep` printed. Give the pods and the machine resolvers that answer, with
no run going (OSCAR's queue empty):

```bash
sudo tee /etc/systemd/resolved.conf.d/public-dns.conf > /dev/null <<'EOF'
[Resolve]
DNS=1.1.1.1 8.8.8.8
EOF
sudo systemctl restart systemd-resolved
sudo tee /etc/rancher/k3s/resolv.conf > /dev/null <<'EOF'
nameserver 1.1.1.1
nameserver 8.8.8.8
EOF
if ! sudo grep -q '^resolv-conf:' /etc/rancher/k3s/config.yaml; then echo 'resolv-conf: /etc/rancher/k3s/resolv.conf' | sudo tee -a /etc/rancher/k3s/config.yaml; sudo systemctl restart k3s; until sudo kubectl get nodes > /dev/null 2>&1; do sleep 3; done; fi
sudo kubectl -n kube-system rollout restart deployment/coredns
sudo kubectl -n kube-system rollout status deployment/coredns --timeout=120s
```

- The `if` line prints `resolv-conf: /etc/rancher/k3s/resolv.conf` only on a
  machine whose k3s did not read that file yet: k3s reads it at its start, so
  it is restarted there, once. Elsewhere it prints nothing and k3s goes on.
- CoreDNS keeps the resolvers it started with: the last two lines start it
  again, in a few seconds.

Then the 30 lookups again: one count, of the provider's address.

### No leader election on one machine (a machine installed before #1548)

On etcd, k3s keeps electing a leader among its servers, as for a cluster of
several. Each of its controllers renews a lease every few seconds, and one
that cannot stops the whole of k3s. What the test machine showed on
2026-12-04, when its disk stalled for minutes:
- k3s's journal: `apply request took too long` (5 s for a read), then
  `leaderelection lost`, then `Main process exited, code=exited,
  status=1/FAILURE`. systemd started k3s again: `systemctl show k3s -p
  NRestarts` counts such restarts, not those made by hand;
- at that start, etcd took four minutes between `restore consistentIndex`
  and `recovered v2 store from snapshot`, the reading of a few megabytes;
- once k3s was back, Traefik's container was left in the state "Unknown":
  OSCAR's pages and Grafana timed out for three hours, until its pod was
  deleted (section 11, the row *OSCAR's pages and Grafana time out after k3s
  restarted*).

With one machine the election protects nothing. Section 3's files turn it off
for the controller manager, the scheduler and the cloud controller manager
(`config.yaml`), and give k3s's own controllers, which cannot turn it off, a
lease of 10 minutes (`leader-election.conf`): a disk that stalls then slows
k3s instead of stopping it. A machine installed before gets them here, with
no run going. k3s restarts (a minute); OSCAR's pods keep running.

```bash
HOST=oscar-test.example.org     # ← yours: this machine's DNS name
cd /opt/oscar
GOING=$(sudo kubectl -n oscar exec deploy/oscar -c oscar -- node --no-warnings -e 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync("/app/data/oscar.db", { readOnly: true }); process.stdout.write(String(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE status IN (?, ?)").get("QUEUED", "RUNNING").n));')
if [ "$GOING" != "0" ]; then echo "STOP: '$GOING' runs are still queued or running. Nothing was changed."
elif sudo grep -qE '^kube-(controller-manager|scheduler|cloud-controller-manager)-arg:' /etc/rancher/k3s/config.yaml; then echo "STOP: /etc/rancher/k3s/config.yaml already sets arguments of these components: add the line '  - leader-elect=false' under each by hand. Nothing was changed."
else
  printf '\nkube-controller-manager-arg:\n  - leader-elect=false\nkube-scheduler-arg:\n  - leader-elect=false\nkube-cloud-controller-manager-arg:\n  - leader-elect=false\n' | sudo tee -a /etc/rancher/k3s/config.yaml > /dev/null
  sudo install -D -m 0644 OSCAR_Deploy/kubernetes/k3s/leader-election.conf /etc/systemd/system/k3s.service.d/oscar-leader-election.conf
  sudo systemctl daemon-reload
  sudo systemctl restart k3s
  for _ in $(seq 1 90); do sudo kubectl get --raw /readyz > /dev/null 2>&1 && break; sleep 2; done
  sudo kubectl wait node --all --for=condition=Ready --timeout=180s
  sudo kubectl -n kube-system delete lease kube-controller-manager kube-scheduler k3s-cloud-controller-manager --ignore-not-found
  sleep 30
  sudo kubectl -n kube-system get lease -o custom-columns=LEASE:.metadata.name,SECONDS:.spec.leaseDurationSeconds,HOLDER:.spec.holderIdentity | grep -v '^apiserver-'
  sudo kubectl get pods -A | grep -vE 'Running|Completed'
  sudo kubectl -n kube-system rollout status deployment/traefik --timeout=300s
  sudo kubectl -n oscar rollout status deployment/oscar --timeout=600s
  curl -sS --retry 5 --retry-delay 3 -w '\nHTTP %{http_code}\n' "https://$HOST/health"
fi
```

What you should see:
- **`delete lease`:** three lines `deleted`, the leases the three components
  held before. Nothing uses them any more.
- **`get lease`:** `k3s` and `k3s-etcd`, `600` seconds each, held by the
  machine's name; neither `kube-controller-manager`, `kube-scheduler` nor
  `k3s-cloud-controller-manager`. One of those three back: k3s did not read
  its line (`sudo grep -n -A1 'arg:' /etc/rancher/k3s/config.yaml`). `45`
  seconds: k3s did not read the drop-in (`systemctl cat k3s` must show
  `oscar-leader-election.conf`).
- **`get pods -A`:** its header line only. A pod `Pending` or `Unknown`,
  Traefik's above all: section 11, the row *OSCAR's pages and Grafana time
  out after k3s restarted*.
- **`/health`:** `HTTP 200`.

### The rest

| What | When | How |
|---|---|---|
| **A new OSCAR release** | when you choose | the three blocks above. |
| **A k3s update** | a patch about once a month, a new minor version about every 4 months (each is maintained about a year) | the install command of step 3 again, with the new `INSTALL_K3S_VERSION` (one minor version at a time). The settings stay. A minute without OSCAR. |
| **k3s's own certificates** | they last a year | renewed when k3s starts within 90 days of their end: an update does it, otherwise `sudo systemctl restart k3s` once a year. |
| **Backups** | as on the VPS | `sudo OSCAR_Deploy/kubernetes/oscar-data.sh save /root/oscar-save-$(date +%F)`: OSCAR stops for a minute, then the database, data files and reports are in that folder. Encrypt it and copy it off the machine. `ENCRYPTION_KEY` stays in your password manager. To restore: section 6a from its step 2, with the key from your password manager (a saved folder has no `.env`) and `oscar-data.sh load <folder>`. |
| **k3s's own snapshots** | by themselves, at 00:00 and 12:00 | k3s on etcd keeps the last 5, in `/var/lib/rancher/k3s/server/db/snapshots` (`sudo k3s etcd-snapshot ls`). They hold the cluster's objects, OSCAR's Secrets (`ENCRYPTION_KEY` among them), the cluster's keys and those that encrypt the Secrets, all encrypted with a key made from the server's token (`/var/lib/rancher/k3s/server/token`). A snapshot and the token together open every Secret: never copy them off the machine together. OSCAR's data is not in them: its backup stays the row above. |
| **Disk** | now and then | `df -h /var/lib/rancher`. Old images are removed only near 85 % full; `sudo k3s crictl rmi --prune` removes the unused ones. |
| **Logs** | when something is wrong | Grafana's *OSCAR · Logs* (section 8a), or `sudo kubectl -n oscar logs deploy/oscar`, `… logs deploy/oscar-dispatcher`, `sudo kubectl -n oscar-runs get events`, `sudo kubectl -n kube-system logs deploy/traefik`. |
| **Monitoring** | with each release | the third block above. |

`oscar-data.sh` runs as root here (`sudo`), so it uses k3s's `kubectl`.

## 10. Removing it

```bash
sudo /usr/local/bin/k3s-uninstall.sh
```

This removes k3s and everything in it, OSCAR's data included: save it first
if you need it.

## 11. When something does not work

| What you see | Why, and what to do |
|---|---|
| During a batch, every run stops for a minute or two, some fail (`RUN_PROCESS_ERROR`, `TOKEN_AUTH_ERROR`), and `sudo journalctl -u k3s` shows `Slow SQL` lines, then `level=fatal msg="Transaction commit failed"` | k3s stopped: the machine still keeps its state in kine over SQLite (#1271). Convert it to etcd: section 9, *k3s on etcd*. |
| k3s's journal shows many `slow fdatasync` or `apply request took too long` during a batch | etcd waits for the disk. Check it as section 3 does, with no batch running; OSCAR's own database shares that disk. A disk over 10 ms at the 99th percentile is too slow for etcd: choose a faster one. |
| k3s restarted by itself (`systemctl show k3s -p NRestarts` above 0), and its journal shows `leaderelection lost` after `apply request took too long` | etcd waited for a disk that stalled, and a controller could not renew its lease in time: k3s stops then, by design (#1548). Read the journal around that time: `sudo journalctl -u k3s --since '<date> <time>' --until '<date> <time>' \| grep -E 'leaderelection lost\|took too long\|Main process exited'`. On one machine the election protects nothing: section 9, *No leader election on one machine*. A start where etcd takes minutes between `restore consistentIndex` and `recovered v2 store from snapshot` is the disk too: check it as section 3 does. Then look at the pods (next row). |
| OSCAR's pages and Grafana time out after k3s restarted (by itself or by hand), also from the machine (`curl -sk --resolve $HOST:443:127.0.0.1 https://$HOST/health` answers `000`), and `sudo kubectl -n kube-system get pods` shows `traefik-…` `Pending` | Traefik's container was left in the state "Unknown": `sudo kubectl -n kube-system get events \| grep -i unknown` shows *Container is in "unknown" state, try killing it before restart*, again and again, and Kubernetes makes no new one. With `externalTrafficPolicy: Local`, ports 80 and 443 then lead nowhere (#1548). Delete the pod: `sudo kubectl -n kube-system delete $(sudo kubectl -n kube-system get pods -o name \| grep '^pod/traefik-')`, then `sudo kubectl -n kube-system rollout status deployment/traefik`. The new pod takes the same volume, so the same certificates; `/health` answers within a minute. After any k3s restart, `sudo kubectl get pods -A \| grep -vE 'Running\|Completed'` lists the pods left so: delete each the same way. |
| Step 2 or 3 stops: *Could not resolve host: github.com*, or k3s's install says *Download failed* | The machine reached GitHub badly: its name lookup (`getent hosts github.com`) or GitHub itself ([githubstatus.com](https://www.githubstatus.com)). Run the same command again; if names keep failing, give the machine and the pods public resolvers (section 3, first step): k3s's pods find the providers through those resolvers too. |
| After k3s's install, pods stay in `ImagePullBackOff` (`svclb-traefik`, `helper-pod-create-pvc-…`), Traefik and its volume `Pending`, and port 443 does not answer from your PC | k3s could not download those images. `sudo kubectl -n kube-system get events \| grep -i pull` says why. *lookup … Try again* or *i/o timeout*: the machine's resolvers are slow or down (`time getent hosts auth.docker.io` takes seconds); give the machine and the pods public resolvers (section 3, first step: both files). k3s is already installed, so name the pods' file in its settings yourself: add the line `resolv-conf: /etc/rancher/k3s/resolv.conf` to `/etc/rancher/k3s/config.yaml` if it is not there (`sudo grep resolv-conf /etc/rancher/k3s/config.yaml`), then `sudo systemctl restart k3s` and `sudo kubectl -n kube-system rollout restart deployment/coredns`: CoreDNS, which every pod asks, keeps the resolvers it started with. A minute later, section 3's last check lists no other address than `10.43.0.10`, `1.1.1.1` and `8.8.8.8` (or the ones you chose). *429 Too Many Requests*: Docker Hub's limit for this address; wait an hour. A pod waiting for its image tries again within 5 minutes. |
| Some runs fail here and pass on another server with the same scenarios: refused before they start, *could not be resolved (ENOTFOUND, 3 tries)* (before 1.11.614: *resolves to a private, loopback or link-local address*), or FAILED with every check passed and `getaddrinfo EAI_AGAIN` / `ENOTFOUND` in their first requests | One of the pods' resolvers refuses this machine. CoreDNS sends each query to one of them at random and logs nothing (#1545). Section 9, *The pods' resolvers*: 30 lookups of the provider's name from OSCAR's pod, then resolvers that answer. |
| The browser warns about Traefik's own certificate (`curl`: *SSL certificate problem: self-signed certificate*) | Let's Encrypt did not give one yet. `sudo kubectl -n kube-system logs deploy/traefik \| grep -i acme \| tail -n 5` says why. *invalidContact … forbidden domain "example.org"* (or the e-mail is still `CHANGE-ME`): the e-mail of section 3 was not changed. Put yours in with `LE_EMAIL=` your address, then `sudo sed -i "s/^\( *email:\).*/\1 $LE_EMAIL/" /var/lib/rancher/k3s/server/manifests/traefik-config.yaml`; `grep -n 'email:'` on that file shows it, and k3s restarts Traefik within a minute. *tls: unrecognized name* right after Traefik restarted: Let's Encrypt's check reached the Traefik that was stopping. Make Traefik ask again without restarting it: `sudo kubectl -n oscar rollout restart deployment/oscar` (a minute without OSCAR), then `curl` again. Otherwise, check that the name points at the machine and port 443 is open (section 1). Let's Encrypt refuses a name after five failed checks in an hour. |
| Everyone is locked out of signing in after a few failed attempts | OSCAR sees one address for everyone. `sudo kubectl -n kube-system get service traefik -o jsonpath='{.spec.externalTrafficPolicy}'` must say `Local`: `traefik-config.yaml` was not in place, or was changed. |
| A file over 50 MB is refused with 413 | On purpose, as on the VPS (`overlays/k3s/middleware.yaml`). |
| Are answers compressed? | Yes, by Traefik, for text (`overlays/k3s/compression.yaml`: JSON, JavaScript, CSS, HTML); OSCAR compresses nothing itself. Check: `curl -sk -o /dev/null -D - -H 'Accept-Encoding: gzip' https://HOST/js/scenarios.js \| grep -i '^content-encoding'` names `gzip`. |
| `/health` answers `no available server`, `HTTP 503` | Traefik has no pod of OSCAR to send the request to. In the seconds after a rollout that is expected: Traefik takes the new pod a moment after it is ready, which is why the guide's `curl` asks again (`--retry`), and one such line above a good answer is nothing. If `HTTP 503` is the last line: `sudo kubectl -n oscar get pods` must show `oscar-…` as `1/1 Running`. `0/1`: OSCAR is still starting (a large database takes minutes to migrate at the first start of a release), or does not start: `sudo kubectl -n oscar logs deploy/oscar -c oscar --tail=30`. |
| Runs end as *the run's pod did not start* | `sudo kubectl -n oscar-runs get events`: the run image cannot be pulled (`RUN_IMAGE`), or the quota is full. |
| Every run fails at once, *the runner agent could not be reached* | The dispatcher is not running: `sudo kubectl -n oscar logs deploy/oscar-dispatcher`. |
| During a large batch OSCAR's pages stop answering, or a second batch cannot be started | Too many runs at once for the machine's CPUs: OSCAR waits for a CPU and answers its health check late. `sudo kubectl -n oscar get events \| grep -i unhealthy` shows `Readiness probe failed … context deadline exceeded`. Lower *Max Concurrent Runs* to about one per vCPU (section 7). Manifests from before November 2026 took OSCAR out of service after 30 s of slow answers and restarted it after 90 s: pull and apply the overlay again. |
| Runs of a large batch get 429 from the simulator | This machine's address is not trusted by the simulator (section 8). |
| `kubectl`: *permission denied* on `/etc/rancher/k3s/k3s.yaml` | Use `sudo`: the kubeconfig is root's only, on purpose. |
| `/grafana/` answers *restricted to administrators* (401) | Nobody is signed in to OSCAR in this browser, or not as an administrator: sign in to OSCAR first, then open Grafana. |
| Step 3 of section 8a: *no matches for kind "ServiceMonitor"* | The chart was not in yet: its install is a job, `sudo kubectl -n kube-system logs job/helm-install-kube-prometheus-stack` says how far it got. Run step 3 again. |
| Alertmanager's pod waits (*ContainerCreating*) | The Secret `oscar-alertmanager` is missing in `monitoring` (section 8a, step 1). |
| *OSCAR · Kubernetes* shows no run | Runs are pods in pod mode only (`overlays/k3s`), and a run shorter than 15 s may come and go between two readings. |
