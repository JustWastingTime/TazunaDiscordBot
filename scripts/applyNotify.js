const WEBHOOK_PATTERN = /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w.-]+\/?$/;

export function isDiscordWebhookUrl(value) {
  return WEBHOOK_PATTERN.test(String(value || '').trim());
}

const QUICKCHART_CREATE_URL = 'https://quickchart.io/chart/create';

/** Chart.js config for the last 30 days of fan gain, drawn by QuickChart. */
export function applicationChartConfig(dailyGains) {
  const values = dailyGains.slice(-30);
  return {
    type: 'line',
    data: {
      labels: values.map((_, index) => String(index + 1)),
      datasets: [{
        label: 'Daily fans',
        data: values,
        borderColor: 'rgba(196, 93, 122, 1)',
        backgroundColor: 'rgba(229, 122, 155, 0.18)',
        borderWidth: 2,
        fill: true,
        tension: 0.35,
        pointRadius: 0,
      }],
    },
    options: {
      plugins: {
        legend: { display: false },
        title: {
          display: true,
          text: 'Last 30 days · daily fan gain',
          color: '#5c3a46',
          font: { size: 14, weight: '600' },
        },
      },
      scales: {
        x: { ticks: { maxTicksLimit: 10, color: '#8a6a74', font: { size: 10 } }, grid: { display: false } },
        y: { ticks: { color: '#8a6a74', font: { size: 10 } }, grid: { color: 'rgba(196, 93, 122, 0.12)' } },
      },
    },
  };
}

/** Returns a short QuickChart image URL for the applicant's daily gains, or null. Never throws. */
export async function applicationChartUrl(dailyGains) {
  const gains = (Array.isArray(dailyGains) ? dailyGains : [])
    .map((value) => Number(value) || 0);
  if (!gains.length) return null;
  try {
    const response = await fetch(QUICKCHART_CREATE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        width: 640,
        height: 280,
        backgroundColor: '#fff8fa',
        format: 'png',
        version: '4',
        chart: applicationChartConfig(gains),
      }),
    });
    if (!response.ok) return null;
    const payload = await response.json();
    return typeof payload?.url === 'string' && payload.url.startsWith('https://') ? payload.url : null;
  } catch (error) {
    console.warn('Application chart error', error.message);
    return null;
  }
}

export async function notifyApplicationWebhook(webhookUrl, input) {
  const url = String(webhookUrl || '').trim();
  if (!url || !isDiscordWebhookUrl(url)) return { sent: false, reason: 'not_configured' };
  const clubs = (input.clubNames || []).filter(Boolean);
  const fields = [
    { name: 'IGN', value: String(input.ign || 'Unknown'), inline: true },
    { name: 'Discord', value: String(input.discordUsername || '—'), inline: true },
    { name: 'Uma ID', value: `\`${input.umaId}\``, inline: true },
    { name: 'Daily average', value: Number(input.dailyAverage || 0).toLocaleString('en-US'), inline: true },
    { name: 'Monthly gain', value: Number(input.monthlyGain || 0).toLocaleString('en-US'), inline: true },
    { name: 'Current club', value: String(input.currentClubName || 'Unattached'), inline: true },
  ];
  if (input.notes) fields.push({ name: 'Notes', value: String(input.notes).slice(0, 900), inline: false });
  try {
    const chartUrl = await applicationChartUrl(input.dailyGains);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'Club applications',
        embeds: [{
          title: 'New club application',
          description: clubs.length
            ? `**${input.ign}** applied to **${clubs.join(', ')}**.`
            : `**${input.ign}** sent an application.`,
          color: 0xe57a9b,
          fields,
          ...(chartUrl ? { image: { url: chartUrl } } : {}),
          url: `https://uma.moe/profile/${encodeURIComponent(input.umaId)}`,
          timestamp: new Date().toISOString(),
        }],
      }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      console.error('Application webhook failed', response.status, body.slice(0, 300));
      return { sent: false, reason: 'http_error' };
    }
    return { sent: true };
  } catch (error) {
    console.error('Application webhook error', error.message);
    return { sent: false, reason: 'exception' };
  }
}
