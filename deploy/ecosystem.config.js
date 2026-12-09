// Alternative to the systemd unit — use ONE of the two, not both.
// Start with:   pm2 start deploy/ecosystem.config.js
// Persist across reboots: pm2 save && pm2 startup   (follow the printed instructions)
module.exports = {
  apps: [{
    name: 'antier-insights',
    script: 'server.js',
    cwd: __dirname + '/..',
    env: {
      NODE_ENV: 'production'
    },
    restart_delay: 5000,
    max_restarts: 10
  }]
};
