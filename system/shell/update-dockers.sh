#!/bin/bash

# ============================================================
# Docker Compose Auto-Update Script
# Folders: adguardhome, nginx-proxy-manager
# ============================================================

set -euo pipefail

# ---------- CONFIG ----------
DOCKER_DIRS=(
    "/opt/adguardhome"
    "/opt/nginx-proxy-manager"
)

LOG_DIR="/var/log/docker-update"
LOG_FILE="$LOG_DIR/update-$(date +%Y%m%d_%H%M%S).log"
BACKUP_BEFORE_UPDATE=true   # Backup .env & compose file trước khi update

# ---------- COLORS ----------
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
RESET='\033[0m'

# ---------- HELPERS ----------
log()    { echo -e "$(date '+%Y-%m-%d %H:%M:%S') | $*" | tee -a "$LOG_FILE"; }
info()   { log "${CYAN}[INFO]${RESET}  $*"; }
ok()     { log "${GREEN}[OK]${RESET}    $*"; }
warn()   { log "${YELLOW}[WARN]${RESET}  $*"; }
error()  { log "${RED}[ERROR]${RESET} $*"; }
banner() { echo -e "\n${BOLD}${CYAN}===== $* =====${RESET}\n" | tee -a "$LOG_FILE"; }

check_requirements() {
    for cmd in docker; do
        if ! command -v "$cmd" &>/dev/null; then
            error "Required command not found: $cmd"
            exit 1
        fi
    done

    # Detect docker compose v1 vs v2
    if docker compose version &>/dev/null 2>&1; then
        COMPOSE_CMD="docker compose"
    elif command -v docker-compose &>/dev/null; then
        COMPOSE_CMD="docker-compose"
    else
        error "Neither 'docker compose' nor 'docker-compose' found!"
        exit 1
    fi

    info "Using compose command: ${BOLD}$COMPOSE_CMD${RESET}"
}

backup_config() {
    local dir="$1"
    local name
    name=$(basename "$dir")
    local backup_dir="$dir/backups/$(date +%Y%m%d_%H%M%S)"

    mkdir -p "$backup_dir"
    [[ -f "$dir/docker-compose.yml" ]]  && cp "$dir/docker-compose.yml"  "$backup_dir/"
    [[ -f "$dir/docker-compose.yaml" ]] && cp "$dir/docker-compose.yaml" "$backup_dir/"
    [[ -f "$dir/.env" ]]               && cp "$dir/.env"                 "$backup_dir/"

    info "[$name] Backup saved → $backup_dir"
}

get_compose_file() {
    local dir="$1"
    if [[ -f "$dir/docker-compose.yml" ]]; then
        echo "$dir/docker-compose.yml"
    elif [[ -f "$dir/docker-compose.yaml" ]]; then
        echo "$dir/docker-compose.yaml"
    else
        echo ""
    fi
}

update_service() {
    local dir="$1"
    local name
    name=$(basename "$dir")

    banner "Updating: $name"

    # Kiểm tra thư mục tồn tại
    if [[ ! -d "$dir" ]]; then
        error "[$name] Directory not found: $dir — skipping."
        return 1
    fi

    # Kiểm tra file compose
    local compose_file
    compose_file=$(get_compose_file "$dir")
    if [[ -z "$compose_file" ]]; then
        error "[$name] No docker-compose.yml found in $dir — skipping."
        return 1
    fi

    info "[$name] Compose file: $compose_file"

    # Backup (nếu bật)
    if [[ "$BACKUP_BEFORE_UPDATE" == true ]]; then
        backup_config "$dir"
    fi

    cd "$dir"

    # Bước 1: Pull image mới nhất
    info "[$name] Pulling latest images..."
    if $COMPOSE_CMD pull 2>&1 | tee -a "$LOG_FILE"; then
        ok "[$name] Images pulled successfully."
    else
        error "[$name] Failed to pull images."
        return 1
    fi

    # Bước 2: Restart với image mới (recreate nếu có thay đổi)
    info "[$name] Restarting containers..."
    if $COMPOSE_CMD up -d --remove-orphans 2>&1 | tee -a "$LOG_FILE"; then
        ok "[$name] Containers restarted successfully."
    else
        error "[$name] Failed to restart containers."
        return 1
    fi

    # Bước 3: Kiểm tra trạng thái container
    info "[$name] Container status:"
    $COMPOSE_CMD ps 2>&1 | tee -a "$LOG_FILE"

    ok "[$name] Update complete!"
}

cleanup_images() {
    banner "Cleaning up dangling images"
    info "Removing unused/dangling Docker images..."
    if docker image prune -f 2>&1 | tee -a "$LOG_FILE"; then
        ok "Cleanup done."
    else
        warn "Cleanup failed or nothing to remove."
    fi
}

print_summary() {
    banner "Update Summary"
    echo -e "${BOLD}Services updated:${RESET}" | tee -a "$LOG_FILE"
    for dir in "${DOCKER_DIRS[@]}"; do
        local name
        name=$(basename "$dir")
        echo -e "  ${GREEN}✔${RESET}  $name  ($dir)" | tee -a "$LOG_FILE"
    done
    echo "" | tee -a "$LOG_FILE"
    info "Full log saved → $LOG_FILE"
}

# ---------- MAIN ----------
main() {
    # Tạo thư mục log nếu chưa có
    mkdir -p "$LOG_DIR"

    banner "Docker Compose Update Script"
    info "Start time: $(date)"
    info "Log file  : $LOG_FILE"

    check_requirements

    local failed=0

    for dir in "${DOCKER_DIRS[@]}"; do
        if ! update_service "$dir"; then
            warn "$(basename "$dir") encountered errors — continuing with next service."
            ((failed++)) || true
        fi
    done

    cleanup_images
    print_summary

    info "End time: $(date)"

    if [[ $failed -gt 0 ]]; then
        warn "$failed service(s) had errors. Check the log for details."
        exit 1
    fi

    ok "All services updated successfully!"
}

main "$@"