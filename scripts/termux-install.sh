#!/data/data/com.termux/files/usr/bin/sh
# Installs and starts Jini Core on an Android phone using Termux.
# Run:  curl -fsSL https://raw.githubusercontent.com/felohkamba-ke/Jini/main/scripts/termux-install.sh | sh
# It only installs Node and Git, downloads Jini into ~/Jini, and adds a "jini" command.
set -eu
REPO="https://github.com/felohkamba-ke/Jini.git"
echo "Step 1/4: installing Node and Git (this can take a few minutes)..."
pkg update -y >/dev/null 2>&1 || true
pkg install -y nodejs git >/dev/null
echo "Step 2/4: downloading Jini..."
if [ -d "$HOME/Jini/.git" ]; then git -C "$HOME/Jini" pull --ff-only; else git clone --depth 1 "$REPO" "$HOME/Jini"; fi
echo "Step 3/4: adding the 'jini' command..."
mkdir -p "$HOME/bin"
cat > "$HOME/bin/jini" <<'EOS'
#!/data/data/com.termux/files/usr/bin/sh
# jini start | update | token
case "${1:-start}" in
  start)  termux-wake-lock 2>/dev/null || true; cd "$HOME/Jini" && exec node core/main.js ;;
  update) git -C "$HOME/Jini" pull --ff-only ;;
  token)  cat "$HOME/.jini/token" ;;
  *) echo "Use: jini start | jini update | jini token" ;;
esac
EOS
chmod +x "$HOME/bin/jini"
grep -q 'HOME/bin' "$HOME/.profile" 2>/dev/null || echo 'export PATH="$HOME/bin:$PATH"' >> "$HOME/.profile"
export PATH="$HOME/bin:$PATH"
echo "Step 4/4: done."
echo
echo "Start Jini Core any time by typing:  jini start"
echo "Show your connect token with:        jini token"
echo "Update later with:                   jini update"
echo
echo "Starting now. Leave this window open."
exec "$HOME/bin/jini" start
