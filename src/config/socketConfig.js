function updateSocketConfig(args, env = process.env) {
    const useHttps = args.includes('--https');
    const portIndex = args.findIndex(arg => arg === '--port');
    const defaultPort = useHttps ? 2443 : 3000;
    const port = portIndex !== -1 ? parseInt(args[portIndex + 1]) : defaultPort;
    const socketPortIndex = args.findIndex(arg => arg === '--socket-port');
    const socketPort = socketPortIndex !== -1 ? parseInt(args[socketPortIndex + 1]) : 2053;

    // Hinter einem Reverse-Proxy (Docker) ist PUBLIC_URL die Adresse, die der Browser sieht.
    // TLS macht dann der Proxy, Node selbst spricht HTTP und der Socket läuft über dieselbe Adresse.
    const pub = env.PUBLIC_URL ? new URL(env.PUBLIC_URL) : null;

    socketConfig = {
        // Was der Browser für die Socket-Verbindung bekommt
        protocol: pub ? pub.protocol.slice(0, -1) : (useHttps ? 'https' : 'http'),
        host: pub ? pub.hostname : (useHttps ? 'budescharfeseck.gretzinger.net' : 'localhost'),
        socketPort: pub ? Number(pub.port) || (pub.protocol === 'https:' ? 443 : 80) : socketPort,
        // Worauf Node tatsächlich lauscht
        port: port,
        listenSocketPort: socketPort,
        useHttps: useHttps && !pub
    };

    return socketConfig;
}

module.exports = {updateSocketConfig};
