# Running ModelCheck as a public site / 部署成公开网站

On your own computer, `node src/server.ts` is all you need. To let other people use it from a web
address, run it in **public mode** behind an HTTPS proxy.

## What public mode changes
| | Local | Public (`MODELCHECK_PUBLIC=1`) |
|---|---|---|
| Endpoint addresses | anything | public hosts only: every address the name resolves to must be public; no redirects followed |
| Who may call the API | pages from 127.0.0.1 / localhost | only `MODELCHECK_ORIGIN` (requests without an Origin are refused) |
| Checks at once | 1 | `MODELCHECK_MAX_JOBS` (default 4), 1 per visitor, `MODELCHECK_PER_HOUR` per visitor (default 10); model lists and video files 60 a minute |
| Reference profiles | saved to `profiles/` | offered for download, never saved |
| Video files | 300 MB | 100 MB |
| Page | "runs on your computer" | says keys pass through the server (memory only, never logged), links `MODELCHECK_SOURCE_URL` if set |

The visitor is the first address in `X-Forwarded-For`: the proxy must set it (Caddy and nginx do).

## The operating system must refuse private destinations too
A host name can resolve to a public address when checked and a private one a moment later. Run the
service with the kernel refusing private destinations; `deploy/modelcheck.service` does this with
systemd's `IPAddressDeny` (loopback, private ranges, link-local and cloud metadata), allows only the
local DNS stub, and listens on a unix socket so the proxy needs no loopback port.

## Steps (Ubuntu, systemd, Caddy)
```sh
sudo useradd --system --home /opt/modelcheck --shell /usr/sbin/nologin modelcheck
sudo mkdir -p /opt/modelcheck/app && sudo tar xzf modelcheck.tgz -C /opt/modelcheck/app
sudo cp /opt/modelcheck/app/deploy/modelcheck.service /etc/systemd/system/
sudo sed -i 's|https://check.example.com|https://your.site|' /etc/systemd/system/modelcheck.service
sudo systemctl daemon-reload && sudo systemctl enable --now modelcheck
```
Caddy:
```
your.site {
	encode gzip
	request_body {
		max_size 110MB
	}
	reverse_proxy unix//run/modelcheck/http.sock
}
```
Node 22.18 or newer. c2patool (optional) verifies video signatures: <https://github.com/contentauth/c2pa-rs/releases>.
