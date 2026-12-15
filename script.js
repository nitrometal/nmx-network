let currentSession = null;
let serversList = [];
let alertTimeout = null;

document.addEventListener('DOMContentLoaded', () => {
    const logoEl = document.getElementById('logo');
    if (logoEl) {
        const logoCandidates = ['logo.png', 'logo.webp', 'logo.jpg', 'logo.jpeg', 'logo.svg'];
        let logoIndex = 0;

        const tryNextLogo = () => {
            logoIndex += 1;
            if (logoIndex < logoCandidates.length) {
                logoEl.src = logoCandidates[logoIndex];
            } else {
                logoEl.style.display = 'none';
            }
        };

        logoEl.addEventListener('error', tryNextLogo);

        if (logoEl.complete && logoEl.naturalWidth === 0) {
            tryNextLogo();
        }
    }

    const telegramBtn = document.getElementById('telegramButton');
    if (telegramBtn) {
        telegramBtn.onclick = function() {
            window.location.href = 'https://t.me/nmx_network';
        };
    }

    document.querySelectorAll('input[name="wgPort"]').forEach(radio => {
        radio.addEventListener('change', () => {
            if (document.getElementById('step3').classList.contains('is-open')) {
                refreshConfigPreview();
            }
        });
    });

    checkCachedSession();
});

function setConnectedUI(isConnected) {
    const connectWrap = document.getElementById('connectWrap');
    const sessionContainer = document.getElementById('sessionContainer');

    if (connectWrap) {
        connectWrap.classList.toggle('is-open', !isConnected);
    }
    if (sessionContainer) {
        sessionContainer.classList.toggle('is-open', isConnected);
    }
}

function checkCachedSession() {
    const cachedSession = localStorage.getItem('protonSession');
    const expires = localStorage.getItem('protonSessionExpires');

    if (cachedSession && expires) {
        const now = new Date().getTime();
        if (now < parseInt(expires, 10)) {
            try {
                currentSession = JSON.parse(cachedSession);
            } catch (e) {
                currentSession = cachedSession;
            }

            setConnectedUI(true);

            fetchAndRenderServers(currentSession).then(() => {
                showAlert('Session restored');
            }).catch(err => {
                showAlert('Failed to load servers: ' + err.message, true);
                clearSession();
            });
        } else {
            clearSession();
        }
    }
}

function showAlert(msg, isError = false) {
    const box = document.getElementById('alertBox');
    if (!box) return;

    if (alertTimeout) {
        clearTimeout(alertTimeout);
    }

    box.textContent = msg;
    box.className = `alert-box alert-show ${isError ? 'alert-error' : 'alert-success'}`;

    alertTimeout = setTimeout(() => {
        box.classList.remove('alert-show');
    }, 4000);
}

async function apiRequest(endpoint, body = null) {
    const baseUrl = 'https://warp-api.cfd';
    const headers = { 'Content-Type': 'application/json' };
    const options = {
        method: 'POST',
        headers: headers
    };
    if (body !== null) {
        options.body = JSON.stringify(body);
    }

    const res = await fetch(`${baseUrl}${endpoint}`, options);
    const data = await res.json();

    if (!data.ok) {
        const errorMessage = data.error || 'Unknown API error';
        const lowerError = errorMessage.toLowerCase();
        if (lowerError.includes('token') || lowerError.includes('session') || res.status === 401 || res.status === 403) {
            if (typeof clearSession === 'function') {
                clearSession();
            }
            throw new Error('Session expired or invalid. Please reconnect.');
        }
        throw new Error(errorMessage);
    }

    return data;
}

async function fetchAndRenderServers(session) {
    const serversData = await apiRequest('/api/proton/servers', { session: session });
    serversList = Array.isArray(serversData.servers) ? serversData.servers : [];
    document.getElementById('step2').classList.add('is-open');
}

async function connectProxy() {
    const btn = document.getElementById('btnConnect');
    btn.textContent = 'Connecting...';
    btn.disabled = true;

    try {
        const sessionData = await apiRequest('/api/proton/session', {});
        currentSession = sessionData.session;
        const expires = new Date().getTime() + 24 * 60 * 60 * 1000;
        localStorage.setItem('protonSession', JSON.stringify(currentSession));
        localStorage.setItem('protonSessionExpires', expires.toString());

        setConnectedUI(true);
        await fetchAndRenderServers(currentSession);
        showAlert('Connected to NMX Network');
    } catch (error) {
        showAlert(error.message, true);
        setConnectedUI(false);
    } finally {
        btn.textContent = 'Connect to the NMX Network';
        btn.disabled = false;
    }
}

async function getOrGeneratePrivateKey() {
    let wgPrivKeyBase64 = localStorage.getItem('wgPrivateKey');
    const cachedCert = localStorage.getItem('protonCertData');

    if (wgPrivKeyBase64 && cachedCert) {
        return wgPrivKeyBase64;
    }

    const seed = nacl.randomBytes(32);
    const edKeyPair = nacl.sign.keyPair.fromSeed(seed);
    const edPubKeyBase64 = nacl.util.encodeBase64(edKeyPair.publicKey);
    const pemPublicKey = `-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA${edPubKeyBase64}\n-----END PUBLIC KEY-----\n`;

    const hash = nacl.hash(seed);
    const wgPrivKey = new Uint8Array(32);
    for (let i = 0; i < 32; i++) wgPrivKey[i] = hash[i];
    wgPrivKey[0] &= 248;
    wgPrivKey[31] &= 127;
    wgPrivKey[31] |= 64;

    wgPrivKeyBase64 = nacl.util.encodeBase64(wgPrivKey);

    const certData = await apiRequest('/api/proton/certificate', {
        session: currentSession,
        clientPublicKey: pemPublicKey,
        persistent: true
    });

    localStorage.setItem('wgPrivateKey', wgPrivKeyBase64);
    localStorage.setItem('protonCertData', JSON.stringify(certData));

    return wgPrivKeyBase64;
}

function buildAllConfigsJson(wgPrivKeyBase64) {
    const selectedPort = document.querySelector('input[name="wgPort"]:checked')?.value || '51820';

    const sortedServers = [...serversList].sort((a, b) => {
        const countryA = (a.exitCountry || '').toLowerCase();
        const countryB = (b.exitCountry || '').toLowerCase();
        if (countryA !== countryB) return countryA.localeCompare(countryB);
        return (a.load - b.load) || a.name.localeCompare(b.name);
    });

    const configs = sortedServers
        .filter(srv => srv.entryIp && srv.publicKey)
        .map(srv => ({
            country: (srv.exitCountry || 'unknown').toLowerCase(),
            endpoint: `${srv.entryIp}:${selectedPort}`,
            peer: srv.publicKey,
            priv: wgPrivKeyBase64
        }));

    return JSON.stringify(configs, null, 2);
}

async function refreshConfigPreview() {
    if (!serversList.length) return;
    try {
        const wgPrivKeyBase64 = await getOrGeneratePrivateKey();
        document.getElementById('wgConfigText').value = buildAllConfigsJson(wgPrivKeyBase64);
    } catch (error) {
        showAlert(error.message, true);
    }
}

async function generateConfig() {
    const btn = document.getElementById('btnGenerate');
    btn.textContent = 'Loading...';
    btn.disabled = true;

    try {
        if (!serversList.length) {
            throw new Error('No servers available');
        }

        const wgPrivKeyBase64 = await getOrGeneratePrivateKey();
        const jsonOutput = buildAllConfigsJson(wgPrivKeyBase64);

        document.getElementById('wgConfigText').value = jsonOutput;
        document.getElementById('step3').classList.add('is-open');

        showAlert('Servers loaded');
    } catch (error) {
        showAlert(error.message, true);
    } finally {
        btn.textContent = 'Load Servers';
        btn.disabled = false;
    }
}

async function downloadZipFromJson(jsonText) {
    const zip = new JSZip();
    zip.file('NMX Network.json', jsonText);
    const content = await zip.generateAsync({ type: 'blob' });
    saveBlobAsFile(content, 'NMX Network.zip');
}

async function downloadAllZip() {
    const btn = document.getElementById('btnDwnlAll');
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Creating ZIP...';

    try {
        const privKey = await getOrGeneratePrivateKey();
        const jsonText = buildAllConfigsJson(privKey);
        document.getElementById('wgConfigText').value = jsonText;
        await downloadZipFromJson(jsonText);
    } catch (error) {
        showAlert('Archive error: ' + error.message, true);
    } finally {
        btn.disabled = false;
        btn.textContent = originalText;
    }
}

function saveBlobAsFile(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

function clearSession() {
    localStorage.removeItem('protonSession');
    localStorage.removeItem('protonSessionExpires');
    localStorage.removeItem('wgPrivateKey');
    localStorage.removeItem('protonCertData');
    localStorage.removeItem('wgSeed');

    currentSession = null;
    serversList = [];

    setConnectedUI(false);

    const step2 = document.getElementById('step2');
    const step3 = document.getElementById('step3');

    step2.classList.remove('is-open');
    step3.classList.remove('is-open');

    setTimeout(() => {
        if (!step3.classList.contains('is-open')) {
            document.getElementById('wgConfigText').value = '';
        }
    }, 400);
}
