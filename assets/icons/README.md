# Product icons

These transparent PNGs are used as Discord thumbnails and Microsoft Teams
header images. The base icons are at most 256 px; the white active variants
keep their vendor dimensions. They are locally hosted with the other Nowlert
assets, so card rendering does not depend on a vendor CDN at delivery time.

Every infrastructure product image below is derived from an official vendor
page or official source repository. Conversion is limited to rasterization,
scaling, transparent-background cleanup, centering in a square canvas, and,
for the WebUI's `*-mark.png` files, cropping to the brand mark.
Light or reverse vendor variants are used where needed for Teams' dark card
surface. The application notification icons (Checkmk, Semaphore, Sonarr,
Radarr, Metabase and GitHub Actions) and the white active variants are
described in [application-alerts-attribution.md](application-alerts-attribution.md).

| Integration | Asset | Source | Notes |
|---|---|---|---|
| Xen Orchestra | `xen-orchestra.png` | [Vates Xen Orchestra repository](https://github.com/vatesfr/xen-orchestra/blob/master/packages/xo-web/src/assets/favicon.svg) | Official application favicon |
| Grafana | `grafana.png` | [Grafana repository](https://github.com/grafana/grafana/blob/main/public/img/grafana_icon.svg) | Official Grafana mark |
| Prometheus | `prometheus.png` | [Prometheus repository](https://github.com/prometheus/prometheus/blob/main/documentation/images/prometheus-logo.svg) | Official Prometheus mark |
| Portainer | `portainer.png` | [Portainer repository](https://github.com/portainer/portainer/blob/develop/app/assets/ico/logomark.svg) | Official logomark |
| Proxmox VE | `proxmox.png` | [Proxmox VE repository](https://github.com/proxmox/pve-manager/blob/master/www/images/logo-128.png) | Official application logo |
| QNAP | `qnap.png` | [QNAP marketing resources](https://marketing.qnap.com/resource/qnap-logo-standard/) | Standard official logo |
| Synology | `synology.png` | [Synology branding](https://www.synology.com/en-global/company/branding) | Standard official logo |
| TrueNAS | `truenas.png` | [TrueNAS WebUI repository](https://github.com/truenas/webui/blob/master/src/assets/icons/custom/truenas-logo-mark-color.svg) | Official color mark |
| UniFi Network | `unifi-network.png` | [Ubiquiti brand resources](https://techspecs.ui.com/brand) | Official Network lockup |
| UniFi Protect | `unifi-protect.png` | [Ubiquiti brand resources](https://techspecs.ui.com/brand) | Official Protect lockup |
| UniFi Drive | `unifi-drive.png` | [Ubiquiti brand resources](https://techspecs.ui.com/brand) | Official UniFi mark; the brand page does not publish a Drive-specific asset |
| UniFi Network | `unifi-network-mark.png` | [Ubiquiti brand resources](https://techspecs.ui.com/brand) | Brand mark cropped from `unifi-network.png` for the WebUI's small icons |
| UniFi Protect | `unifi-protect-mark.png` | [Ubiquiti brand resources](https://techspecs.ui.com/brand) | Brand mark cropped from `unifi-protect.png` for the WebUI's small icons |
| UniFi Drive | `unifi-drive-mark.png` | [Ubiquiti brand resources](https://techspecs.ui.com/brand) | Brand mark cropped from `unifi-drive.png` for the WebUI's small icons |
| Zabbix | `zabbix.png` | [Zabbix repository](https://github.com/zabbix/zabbix/blob/master/sass/img/zabbix-logo-compact.svg) | Official compact logo |
| Redfish | `redfish.png` | [DMTF Redfish Developer Hub](https://redfish.dmtf.org/) | Official DMTF Redfish logo |
| Supermicro | `supermicro.png` | [Supermicro logo resources](https://www.supermicro.com/en/supermicro-logos) | Official corporate logo |
| HPE iLO | `hpe-ilo.png` | [HPE media assets](https://www.hpe.com/us/en/newsroom/media-assets.html) | Official reverse HPE logo |
| Dell iDRAC | `dell-idrac.png` | [Dell media library](https://www.dell.com/en-us/dt/corporate/newsroom/media-library.htm) | Official Dell Technologies mark |
| Dell iDRAC | `dell-idrac-mark.png` | [Dell media library](https://www.dell.com/en-us/dt/corporate/newsroom/media-library.htm) | Brand mark cropped from `dell-idrac.png` for the WebUI's small icons |
| Checkmk | `checkmk.png` | [Checkmk website icon](https://checkmk.com/android-chrome-192x192.png) | Official website icon, 192 px; see the attribution file |
| Semaphore | `semaphore.png` | [Homarr Labs dashboard-icons](https://github.com/homarr-labs/dashboard-icons) | Community icon set; see the attribution file |
| Sonarr | `sonarr.png` | [Homarr Labs dashboard-icons](https://github.com/homarr-labs/dashboard-icons) | Community icon set; see the attribution file |
| Radarr | `radarr.png` | [Homarr Labs dashboard-icons](https://github.com/homarr-labs/dashboard-icons) | Community icon set; see the attribution file |
| Metabase | `metabase.png` | [Homarr Labs dashboard-icons](https://github.com/homarr-labs/dashboard-icons) | Community icon set; see the attribution file |
| GitHub Actions | `github-actions.png`, `github-actions-white.png` | [Homarr Labs dashboard-icons](https://github.com/homarr-labs/dashboard-icons); [GitHub logo package](https://brand.github.com/GitHub_Logos.zip) | Homarr-derived icon kept for existing card URLs; the white variant is GitHub's official Invertocat; see the attribution file |
| Home Assistant | `home-assistant.png` | [Home Assistant frontend repository](https://github.com/home-assistant/frontend/blob/dev/public/static/icons/favicon-512x512.png) | Official application icon |
| Generic webhook | `nowlert.png` | Nowlert product asset | Approved Nowlert product mark |

The Redfish mark is used in accordance with the
[DMTF Redfish logo guidelines](https://www.dmtf.org/sites/default/files/standards/documents/DSP4015_1.0.pdf).
Product names and marks remain trademarks of their respective owners. Their
presence identifies the notification source and does not imply endorsement.

## WebUI output icons

The Discord, MQTT, and ntfy SVG paths in this directory are from Simple Icons
16.27.0, distributed under CC0-1.0. Brand names and logos remain trademarks of
their respective owners. The icons are used only to identify configured output
types in the private Nowlert WebUI.
