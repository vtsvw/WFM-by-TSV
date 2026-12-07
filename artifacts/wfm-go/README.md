# WFM by TSV

**Версия: 1.0**

Календарь смен 2/2, таймлайн, статистика, зарплата, отпуска.

## Установка

```bash
cd wfm-go
sudo bash deploy/install.sh
```

Скрипт спросит порт, домен, логин, пароль и нужен ли HTTPS.

Caddy не ставится. Если нужен сертификат — выпуск через **DNS-01** (TXT-запись у Cloudflare). Порты 80 и 443 не занимаются и остаются у hiddify-manager. Служба сама открывает HTTPS на выбранном порту.

Повторный выпуск: `sudo bash /opt/wfm/deploy/issue-dns01.sh example.com /root/.wfm`
