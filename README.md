# Rodinná kasička

Jednoduchá bezplatná webová aplikace pro rodinu na zapisování sprostých slov (**5 Kč za slovo**) s volitelnou **živou synchronizací mezi všemi mobily přes Firebase Realtime Database (tarif Spark zdarma, bez platební karty)**.

- **Živá aplikace (GitHub Pages):** https://tondaslav.github.io/rodinna-kasicka/
- **Lze přidat na plochu telefonu (PWA):** na mobilu stačí zvolit *Přidat na plochu* / *Instalovat aplikaci*.

## Jak zapnout živé propojení pro celou rodinu (zdarma, bez karty)

1. Otevřete [Firebase Console](https://console.firebase.google.com/) a založte nový projekt (tarif **Spark** je trvale zdarma a nevyžaduje platební kartu).
2. V levém menu zvolte **Build → Realtime Database → Create Database** (region např. `europe-west1`).
3. V záložce **Rules (Pravidla)** vložte obsah souboru [`database.rules.json`](./database.rules.json) a klikněte na **Publish**.
4. Zkopírujte URL databáze (např. `https://vas-projekt-default-rtdb.europe-west1.firebasedatabase.app`) a vložte ji v aplikaci do **Nastavení → Propojení zařízení**.
5. Klikněte na **Sdílet odkaz rodině** a pošlete vygenerovaný odkaz zbytku rodiny — jejich telefony se po otevření odkazu propojí automaticky.
