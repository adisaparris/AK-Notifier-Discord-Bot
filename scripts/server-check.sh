#!/usr/bin/env bash
# AK Notifier: read-only server check (PLAN.md, Phase 0).
#
# Run it on the server that will host the bot, then send back what it prints:
#
#   bash scripts/server-check.sh > server-report.txt
#
# What it does not do:
#   - It changes nothing. It only runs commands that read: no installs, no
#     restarts, no writes to disk, and it never calls sudo itself.
#   - It does not touch Jellyfin. It looks at Jellyfin's container or service
#     from the outside and never opens its files or settings.
#   - It never prints keys, tokens or passwords. It does not read .env files,
#     container environment variables, service environments or config files,
#     and every line passes through a filter that hides anything that looks
#     like a secret, plus email addresses.
#
# Running it with sudo is optional. Root only adds the program name for each
# listening port, the firewall status, and Docker details when your user is
# not in the docker group.

set -u
export LC_ALL=C

SCRIPT_VERSION=1
DASHBOARD_PORT=8420            # PLAN.md section 8: the dashboard listens on 127.0.0.1:8420
JELLYFIN_TCP_PORTS="8096 8920" # Jellyfin defaults: HTTP, HTTPS
JELLYFIN_UDP_PORTS="1900 7359" # Jellyfin defaults: DLNA, client discovery

SUMMARY=()

have() { command -v "$1" >/dev/null 2>&1; }

# Run a read-only command with a time limit, merging its errors into its output.
run() { timeout 15 "$@" 2>&1; }

heading() { printf '\n## %s\n\n' "$1"; }
field() { printf '%-30s %s\n' "$1:" "${2:-unknown}"; }
note() { SUMMARY+=("$1"); }
indent() { sed 's/^/    /'; }

# Hide anything that looks like a secret, and email addresses. Everything the
# script prints goes through this filter (see the end of the file).
redact() {
  sed -E \
    -e 's#(://)[^/@[:space:]]+:[^/@[:space:]]+@#\1<hidden>@#g' \
    -e 's/(bearer|basic)[[:space:]]+[A-Za-z0-9._~+\/=-]{8,}/\1 <hidden>/Ig' \
    -e 's/((pass(word|wd)?|secret|token|api[_-]?key|apikey|auth[a-z]*|credentials?|private[_-]?key|access[_-]?key|session[_-]?id|cookie)[A-Za-z0-9_-]*["'\'']?[[:space:]]*[=:][[:space:]]*["'\'']?)[^[:space:]"'\'',;&<]+/\1<hidden>/Ig' \
    -e 's/tskey-[A-Za-z0-9-]+/<hidden>/g' \
    -e 's/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/<email hidden>/g' \
    -e 's/[A-Za-z0-9._+=-]{40,}/<long value hidden>/g'
}

# Pull one value out of JSON on stdin. Needs python3; prints "unknown" without it.
json_get() {
  if ! have python3; then echo unknown; return; fi
  python3 -c '
import json, sys
try:
    value = json.load(sys.stdin)
    for key in sys.argv[1:]:
        value = value.get(key) if isinstance(value, dict) else None
except Exception:
    value = None
if value is None:
    print("unknown")
elif isinstance(value, bool):
    print("yes" if value else "no")
elif isinstance(value, (list, dict)):
    print(len(value))
else:
    print(value)
' "$@"
}

# ---------------------------------------------------------------------------

check_system() {
  heading "System"
  local os="unknown"
  if [ -r /etc/os-release ]; then
    # shellcheck disable=SC1091
    os=$(. /etc/os-release && echo "${PRETTY_NAME:-unknown}")
  fi
  field "Operating system" "$os"
  field "Kernel" "$(uname -r)"
  field "Architecture" "$(uname -m)"
  if have systemd-detect-virt; then
    field "Virtualization" "$(systemd-detect-virt 2>/dev/null || true)"
  fi
  if have uptime; then field "Up for" "$(uptime -p 2>/dev/null | sed 's/^up //')"; fi
  local zone="" synced=""
  if have timedatectl; then
    zone=$(timedatectl show -p Timezone --value 2>/dev/null)
    synced=$(timedatectl show -p NTPSynchronized --value 2>/dev/null)
  fi
  if [ -z "$zone" ] && [ -r /etc/timezone ]; then zone=$(cat /etc/timezone); fi
  if [ -z "$zone" ] && [ -L /etc/localtime ]; then
    zone=$(readlink /etc/localtime | sed 's#.*/zoneinfo/##')
  fi
  field "Time zone" "$zone"
  field "Clock synchronized" "$synced"
  if [ "$(id -u)" -eq 0 ]; then field "Ran as" "root"; else field "Ran as" "a normal user (not root)"; fi
  note "OS: $os, $(uname -m)"
}

check_cpu() {
  heading "CPU"
  local model="unknown" threads cores_per_socket sockets
  if have lscpu; then
    model=$(lscpu | sed -n 's/^Model name:[[:space:]]*//p' | head -1)
    cores_per_socket=$(lscpu | sed -n 's/^Core(s) per socket:[[:space:]]*//p' | head -1)
    sockets=$(lscpu | sed -n 's/^Socket(s):[[:space:]]*//p' | head -1)
  fi
  threads=$(nproc 2>/dev/null || echo unknown)
  field "Model" "${model:-unknown}"
  if [ -n "${cores_per_socket:-}" ] && [ -n "${sockets:-}" ] \
    && [ "$cores_per_socket" -eq "$cores_per_socket" ] 2>/dev/null \
    && [ "$sockets" -eq "$sockets" ] 2>/dev/null; then
    field "Cores / threads" "$((cores_per_socket * sockets)) / $threads"
  else
    field "Threads" "$threads"
  fi
  if [ -r /proc/loadavg ]; then
    field "Load (1, 5, 15 min)" "$(cut -d' ' -f1-3 /proc/loadavg)"
  fi
  # Prebuilt image libraries (sharp, resvg) need at least x86-64-v2 on Intel and AMD.
  if [ "$(uname -m)" = "x86_64" ] && [ -r /proc/cpuinfo ]; then
    local flags level="x86-64 (v1 only)"
    flags=$(grep -m1 '^flags' /proc/cpuinfo)
    if has_flags "$flags" cx16 lahf_lm popcnt sse4_1 sse4_2 ssse3; then
      level="x86-64-v2"
      if has_flags "$flags" avx avx2 bmi1 bmi2 f16c fma movbe xsave; then level="x86-64-v3"; fi
    fi
    field "Instruction set level" "$level"
  fi
  note "CPU: ${model:-unknown}, $threads threads"
}

has_flags() {
  local flags=" $1 " flag
  shift
  for flag in "$@"; do
    case "$flags" in *" $flag "*) ;; *) return 1 ;; esac
  done
}

check_memory() {
  heading "Memory"
  if have free; then
    free -h | indent
    note "Memory: $(free -h | awk '/^Mem:/ {print $2 " total, " $7 " available"}')"
  else
    echo "free is not installed"
  fi
}

check_disk() {
  heading "Disk"
  if have df; then
    df -h -T -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null | indent
    note "Disk: $(df -h / 2>/dev/null | awk 'NR == 2 {print $4 " free of " $2 " on /"}')"
  else
    echo "df is not installed"
  fi
}

# ---------------------------------------------------------------------------

DOCKER_STATE="missing" # missing, denied, down or ok

check_docker() {
  heading "Docker"
  if ! have docker; then
    echo "Docker is not installed."
    note "Docker: not installed"
    return
  fi
  field "Client" "$(run docker --version | head -1)"
  local compose=""
  if compose=$(run docker compose version --short); then
    field "Compose plugin" "$compose"
  else
    compose=""
    if have docker-compose; then
      field "Compose" "only the old docker-compose: $(run docker-compose --version | head -1)"
    else
      field "Compose plugin" "not installed"
    fi
  fi
  field "Installed from" "$(package_source docker-ce docker.io docker)"
  # Whether Docker, and so the bot, comes back after a reboot (Phase 7).
  if have systemctl; then
    field "Starts at boot" "$(systemctl is-enabled docker.service 2>/dev/null || true)"
  fi

  local info
  if ! info=$(run docker info --format '{{.ServerVersion}}|{{.Driver}}|{{.DockerRootDir}}|{{.CgroupVersion}}|{{.CgroupDriver}}|{{.ContainersRunning}}|{{.Containers}}|{{.NCPU}}|{{.MemTotal}}'); then
    case "$info" in
      *"permission denied"*)
        DOCKER_STATE="denied"
        echo "Docker is installed, but this user cannot reach it (not in the docker group)."
        echo "Run this script with sudo to include container details."
        note "Docker: installed, daemon not readable by this user"
        ;;
      *)
        DOCKER_STATE="down"
        echo "Docker is installed, but the daemon did not answer:"
        echo "$info" | grep -v '^[|0-9]*$' | head -3 | indent
        note "Docker: installed, daemon not answering"
        ;;
    esac
    return
  fi
  DOCKER_STATE="ok"
  local version driver root cgroup cgroup_driver running total ncpu mem
  IFS='|' read -r version driver root cgroup cgroup_driver running total ncpu mem <<<"$info"
  field "Engine" "$version"
  field "Storage driver" "$driver"
  local root_free
  root_free=$(df -h "$root" 2>/dev/null | awk 'NR == 2 {print $4 " free"}')
  field "Data folder" "$root (${root_free:-free space unknown})"
  field "Cgroup version / driver" "$cgroup / $cgroup_driver"
  field "Containers" "$running running, $total in total"
  field "CPUs / memory Docker sees" "$ncpu / $((mem / 1024 / 1024)) MiB"
  local warnings
  warnings=$(run docker info --format '{{range .Warnings}}{{println .}}{{end}}' | sed '/^$/d')
  if [ -n "$warnings" ]; then
    echo
    echo "Docker warnings:"
    echo "$warnings" | indent
  fi

  echo
  echo "Running containers:"
  run docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' | indent
  echo
  echo "Current use (one sample):"
  run docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}' | indent
  echo
  echo "Compose projects:"
  run docker compose ls --all 2>/dev/null | indent
  note "Docker: engine $version, compose ${compose:-missing}, running containers: $running"
}

# Turn "N nano-CPUs" and "N bytes" from docker inspect into CPUs and MiB.
# Docker passes numbers to the template as text, so a 0 (no limit) gets here too.
readable_limits() {
  awk '
    / nano-CPUs$/ { sub(/[0-9]+ nano-CPUs$/, $(NF - 1) == 0 ? "none" : ($(NF - 1) / 1e9) " CPUs") }
    /Memory limit: +[0-9]+ bytes$/ { sub(/[0-9]+ bytes$/, $(NF - 1) == 0 ? "none" : int($(NF - 1) / 1048576) " MiB") }
    { print }'
}

# Which package manager installed something, without changing anything.
package_source() {
  local name found=""
  for name in "$@"; do
    if have dpkg-query && dpkg-query -W -f='${db:Status-Status}' "$name" 2>/dev/null | grep -q '^installed$'; then
      found+="apt package $name $(dpkg-query -W -f='${Version}' "$name" 2>/dev/null); "
    fi
    if have snap && snap list "$name" >/dev/null 2>&1; then
      found+="snap $name; "
    fi
  done
  if [ -n "$found" ]; then echo "${found%; }"; else echo "not from apt or snap (manual or other)"; fi
}

# ---------------------------------------------------------------------------

check_tailscale() {
  heading "Tailscale"
  if ! have tailscale; then
    echo "Tailscale is not installed."
    note "Tailscale: not installed"
    return
  fi
  field "Version" "$(run tailscale version | head -1)"
  field "Installed from" "$(package_source tailscale)"
  if have systemctl; then
    field "tailscaled service" "$(systemctl is-active tailscaled 2>/dev/null)"
  fi
  local status state
  status=$(run tailscale status --json)
  state=$(printf '%s' "$status" | json_get BackendState)
  field "State" "$state"
  if [ "$state" = "unknown" ]; then
    printf '%s\n' "$status" | head -2 | indent
  fi
  field "This server online" "$(printf '%s' "$status" | json_get Self Online)"
  field "MagicDNS" "$(printf '%s' "$status" | json_get CurrentTailnet MagicDNSEnabled)"
  local certs
  certs=$(printf '%s' "$status" | json_get CertDomains)
  case "$certs" in
    unknown | 0) field "HTTPS certificates" "not enabled for this tailnet" ;;
    *) field "HTTPS certificates" "enabled" ;;
  esac

  echo
  echo "tailscale serve status (what is already shared, for example Jellyfin):"
  run tailscale serve status | indent
  echo
  echo "tailscale funnel status (anything public):"
  run tailscale funnel status | indent
  note "Tailscale: $state"
}

# ---------------------------------------------------------------------------

LISTENING=""
PORTS_KNOWN=0

check_ports() {
  heading "Ports in use"
  if ! have ss; then
    echo "ss is not installed, so listening ports cannot be listed."
    note "Ports: could not be listed (ss is missing)"
    return
  fi
  PORTS_KNOWN=1
  # Columns: protocol, address:port, program (program names need root for other users' programs).
  LISTENING=$( {
    run ss -H -tlnp | awk '{print "tcp", $4, $6}'
    run ss -H -ulnp | awk '{print "udp", $4, $6}'
  } | sed -E 's/users:\(\("([^"]+)".*/\1/' | awk '{printf "%-5s %-28s %s\n", $1, $2, ($3 == "" ? "-" : $3)}' | sort -u -k1,1 -k2,2)
  printf '%-5s %-28s %s\n' "PROTO" "ADDRESS:PORT" "PROGRAM"
  echo "$LISTENING"
  if [ "$(id -u)" -ne 0 ]; then
    echo
    echo "(\"-\" means the program belongs to another user. Run with sudo to see it.)"
  fi
  echo
  if port_in_use tcp "$DASHBOARD_PORT"; then
    echo "Port $DASHBOARD_PORT (planned dashboard): IN USE"
    note "Port $DASHBOARD_PORT for the dashboard: in use, pick another"
  else
    echo "Port $DASHBOARD_PORT (planned dashboard): free"
    note "Port $DASHBOARD_PORT for the dashboard: free"
  fi
  echo "Note: ports Docker publishes may not appear above. See the Ports column under Docker."

  echo
  if [ "$(id -u)" -eq 0 ] && have ufw; then
    echo "Firewall (ufw):"
    run ufw status | indent
  elif have ufw; then
    echo "Firewall (ufw): needs root to read"
  else
    echo "Firewall (ufw): not installed"
  fi
}

port_in_use() {
  [ -n "$LISTENING" ] && echo "$LISTENING" | awk -v p="$1" -v port="$2" '
    $1 == p { n = split($2, a, ":"); if (a[n] == port) found = 1 }
    END { exit !found }'
}

# ---------------------------------------------------------------------------

check_jellyfin() {
  heading "Jellyfin"
  local how=()

  if [ "$DOCKER_STATE" = "ok" ]; then
    local containers
    containers=$(run docker ps -a --format '{{.Names}}|{{.Image}}' | awk -F'|' 'tolower($0) ~ /jellyfin/ {print $1}')
    local name
    for name in $containers; do
      how+=("Docker container \"$name\"")
      echo "Docker container: $name"
      # Only these fields are read. Environment variables are never requested.
      run docker inspect --format '
    Image:            {{.Config.Image}}
    State:            {{.State.Status}} (since {{.State.StartedAt}})
    Restart policy:   {{.HostConfig.RestartPolicy.Name}}
    Network mode:     {{.HostConfig.NetworkMode}}
    Published ports:  {{range $p, $b := .HostConfig.PortBindings}}{{$p}}->{{range $b}}{{if .HostIp}}{{.HostIp}}:{{end}}{{.HostPort}} {{end}}{{end}}
    CPU limit:        {{if .HostConfig.NanoCpus}}{{.HostConfig.NanoCpus}} nano-CPUs{{else}}none{{end}}
    Memory limit:     {{if .HostConfig.Memory}}{{.HostConfig.Memory}} bytes{{else}}none{{end}}
    Devices:          {{range .HostConfig.Devices}}{{.PathOnHost}} {{end}}
    Compose project:  {{index .Config.Labels "com.docker.compose.project"}}
    Compose file:     {{index .Config.Labels "com.docker.compose.project.config_files"}}
    Folders mounted:{{range .Mounts}}
      {{.Source}} -> {{.Destination}} ({{if .RW}}read-write{{else}}read-only{{end}}){{end}}' "$name" \
        | sed '1{/^$/d}' | readable_limits
      echo
    done
  elif [ "$DOCKER_STATE" != "missing" ]; then
    echo "Docker containers: not checked (see the Docker section)."
    echo
  fi

  if have systemctl; then
    local units unit
    units=$(systemctl list-units --all --type=service --no-legend --plain 'jellyfin*' 2>/dev/null | awk '{print $1}')
    for unit in $units; do
      how+=("systemd service $unit")
      echo "systemd service: $unit"
      systemctl show "$unit" -p ActiveState -p SubState -p UnitFileState -p User -p MemoryMax -p CPUQuotaPerSecUSec 2>/dev/null | indent
      echo
    done
  fi

  local packages
  if have dpkg-query; then
    packages=$(dpkg-query -W -f='${db:Status-Status} ${Package} ${Version}\n' 'jellyfin*' 2>/dev/null | awk '$1 == "installed" {print $2, $3}')
    if [ -n "$packages" ]; then
      how+=("apt packages")
      echo "apt packages:"
      echo "$packages" | indent
      echo
    fi
  fi
  if have snap && snap list 2>/dev/null | grep -qi jellyfin; then
    how+=("snap")
    echo "snap:"
    snap list 2>/dev/null | awk 'NR == 1 || tolower($1) ~ /jellyfin/' | indent
    echo
  fi

  local procs
  procs=$(ps -C jellyfin -o user=,pid=,pcpu=,pmem=,rss=,etime= 2>/dev/null)
  if [ -n "$procs" ]; then
    echo "Running process (user, PID, %CPU, %memory, memory KiB, running for):"
    echo "$procs" | indent
    echo
  fi

  echo "Jellyfin's usual ports:"
  local port
  if [ "$PORTS_KNOWN" -eq 0 ]; then
    echo "    not checked (ports could not be listed)"
  else
    for port in $JELLYFIN_TCP_PORTS; do
      if port_in_use tcp "$port"; then echo "    tcp $port: listening"; else echo "    tcp $port: not listening"; fi
    done
    for port in $JELLYFIN_UDP_PORTS; do
      if port_in_use udp "$port"; then echo "    udp $port: listening"; else echo "    udp $port: not listening"; fi
    done
  fi

  echo
  echo "Hardware video acceleration on the server:"
  if [ -d /dev/dri ]; then
    local devices=(/dev/dri/*)
    echo "    /dev/dri: ${devices[*]##*/}"
  else
    echo "    /dev/dri: none"
  fi
  if have nvidia-smi; then
    echo "    NVIDIA: $(run nvidia-smi --query-gpu=name --format=csv,noheader | tr '\n' ' ')"
  fi

  if [ "${#how[@]}" -eq 0 ]; then
    local seen="not found"
    if [ -n "$procs" ]; then
      seen="a jellyfin process is running, but no container, service or package for it was found"
    fi
    if [ "$DOCKER_STATE" = "denied" ]; then
      note "Jellyfin: $seen (if it runs in Docker, run this with sudo to see it)"
    else
      note "Jellyfin: $seen"
    fi
  else
    local joined
    joined=$(printf '%s, ' "${how[@]}")
    note "Jellyfin: ${joined%, }"
  fi
}

# ---------------------------------------------------------------------------

check_tools() {
  heading "Other tools"
  local tool
  for tool in git curl python3 node; do
    if have "$tool"; then
      field "$tool" "$("$tool" --version 2>&1 | head -1 | cut -d' ' -f1-3)"
    else
      field "$tool" "not installed"
    fi
  done
}

main() {
  echo "# AK Notifier server check"
  echo
  field "Script version" "$SCRIPT_VERSION"
  field "Generated (UTC)" "$(date -u '+%Y-%m-%d %H:%M')"
  check_system
  check_cpu
  check_memory
  check_disk
  check_docker
  check_tailscale
  check_ports
  check_jellyfin
  check_tools

  heading "At a glance"
  local line
  for line in "${SUMMARY[@]}"; do echo "- $line"; done
  echo
  echo "End of report. Nothing was changed."
}

main 2>&1 | redact
