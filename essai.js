import {joinRoom, getRelaySockets} from 'trystero'

const APPLI = 'ismalav/cartouche-essai'
const TAILLE_FICHIER = 512 * 1024
const DUREE_BOUTONS = 10_000
const ATTENTE_MAX = 60_000

const champ = document.querySelector('#code')
const journal = document.querySelector('#journal')
const bilan = {}

function dire(texte) {
  const ligne = document.createElement('li')
  ligne.textContent = texte
  journal.append(ligne)
}


async function empreinte(octets) {
  const somme = new Uint8Array(await crypto.subtle.digest('SHA-256', octets))
  return [...somme].map(octet => octet.toString(16).padStart(2, '0')).join('')
}

async function trajet(connexion) {
  const mesures = await connexion.getStats()
  const transport = [...mesures.values()].find(m => m.type === 'transport' && m.selectedCandidatePairId)
  const paire = transport
    ? mesures.get(transport.selectedCandidatePairId)
    : [...mesures.values()].find(m => m.type === 'candidate-pair' && m.nominated && m.state === 'succeeded')
  if (!paire) return 'inconnu'
  const ici = mesures.get(paire.localCandidateId)
  const enFace = mesures.get(paire.remoteCandidateId)
  const famille = [ici, enFace].map(c => c.address).find(Boolean)
  const version = famille ? (famille.includes(':') ? ' IPv6' : ' IPv4') : ''
  const delai = Math.round((paire.currentRoundTripTime ?? 0) * 1000)
  return `${ici.candidateType}/${enFace.candidateType} ${ici.protocol}${version}, ${delai} ms`
}

// Compare les adresses publiques des deux appareils sans les montrer ni les envoyer en clair.
async function signatureBox(connexion, code) {
  const mesures = [...(await connexion.getStats()).values()]
  const publique = mesures.find(m => m.type === 'local-candidate' && m.candidateType === 'srflx' && m.address?.includes('.'))
  return publique ? empreinte(new TextEncoder().encode(code + publique.address)) : 'inconnue'
}

const pause = duree => new Promise(fini => setTimeout(fini, duree))

async function mesurerFichier(fichier, pair) {
  const octets = new Uint8Array(TAILLE_FICHIER)
  for (let debut = 0; debut < octets.length; debut += 65536)
    crypto.getRandomValues(octets.subarray(debut, debut + 65536))
  const depart = performance.now()
  const recue = await fichier.request(octets, {target: pair, timeoutMs: 60_000})
  bilan.fichier = {intact: recue === (await empreinte(octets)), ms: Math.round(performance.now() - depart)}
  dire(`Fichier de 512 Ko : ${bilan.fichier.intact ? 'intact' : 'ABÎMÉ'} en ${bilan.fichier.ms} ms`)
}

function mesurerBoutons(boutons, echo, pair) {
  return new Promise(fini => {
    const departs = new Map()
    const allersRetours = []
    let numero = 0
    echo.onMessage(recu => {
      allersRetours.push(performance.now() - departs.get(recu))
      departs.delete(recu)
    })
    const horloge = setInterval(() => {
      departs.set(++numero, performance.now())
      boutons.send(numero, {target: pair}).catch(() => {})
    }, 1000 / 60)
    setTimeout(() => {
      clearInterval(horloge)
      setTimeout(() => {
        allersRetours.sort((a, b) => a - b)
        const rang = part => Math.round(allersRetours[Math.floor((allersRetours.length - 1) * part)])
        bilan.boutons = {envoyes: numero, perdus: departs.size, median: rang(0.5), lent: rang(0.99), pire: rang(1)}
        const {perdus, median, lent, pire} = bilan.boutons
        dire(`Boutons : ${numero} envoyés, ${perdus} perdus, ${median} ms (99 % sous ${lent}, pire ${pire})`)
        fini()
      }, 3000)
    }, DUREE_BOUTONS)
  })
}

async function lancer(code) {
  journal.replaceChildren()
  document.querySelector('form').hidden = true
  document.querySelector('#salon').textContent = code
  dire("En attente de l'autre appareil…")
  const depart = performance.now()
  const salon = joinRoom({appId: APPLI, password: code, identity: 'none', maxUsers: 2}, `essai-${code}`)
  const fichier = salon.makeAction('fichier', {kind: 'request'})
  const boutons = salon.makeAction('boutons')
  const echo = salon.makeAction('echo')
  const box = salon.makeAction('box')
  let boxEnFace
  box.onMessage(recue => (boxEnFace = recue))
  let fichierRecu
  const tourDeLautre = new Promise(fini => (fichierRecu = fini))
  fichier.onRequest(async octets => {
    const somme = await empreinte(octets)
    setTimeout(fichierRecu, 1000)
    return somme
  })
  boutons.onMessage((numero, {peerId}) => echo.send(numero, {target: peerId}).catch(() => {}))

  const alarme = setTimeout(() => {
    const relais = Object.values(getRelaySockets()).filter(prise => prise.readyState === 1).length
    dire(`Toujours personne. Relais joignables : ${relais}`)
    bilan.echec ??= 'personne'
  }, ATTENTE_MAX)
  salon.onError(erreur => {
    bilan.echec = erreur.code
    dire(`Connexion impossible : ${erreur.code}`)
  })
  salon.onPeerJoin(async ({peerId}) => {
    clearTimeout(alarme)
    delete bilan.echec
    bilan.connexion = Math.round(performance.now() - depart)
    dire(`Connecté en ${(bilan.connexion / 1000).toFixed(1)} s`)
    const {connection} = salon.getPeers()[peerId]
    const {peerId: moi} = await salon.getSelf()
    await pause(3000)
    bilan.trajet = await trajet(connection)
    bilan.reseau = navigator.connection?.type ?? 'inconnu'
    const boxIci = await signatureBox(connection, code)
    await box.send(boxIci, {target: peerId})
    await pause(2000)
    const connues = boxIci !== 'inconnue' && boxEnFace && boxEnFace !== 'inconnue'
    bilan.memeBox = connues ? boxIci === boxEnFace : null
    dire(`Trajet : ${bilan.trajet}`)
    dire(`Même box : ${bilan.memeBox === null ? 'impossible à dire' : bilan.memeBox ? 'OUI' : 'non'} (réseau : ${bilan.reseau})`)
    try {
      await mesurerBoutons(boutons, echo, peerId)
      if (moi > peerId) await tourDeLautre
      await mesurerFichier(fichier, peerId)
      if (moi < peerId) await tourDeLautre
      bilan.trajetFin = await trajet(connection)
      bilan.fini = true
      dire('Terminé.')
    } catch (erreur) {
      bilan.echec = String(erreur)
      dire(`Essai interrompu : ${erreur.message}`)
    }
  })
  salon.onPeerLeave(() => dire("L'autre appareil est parti."))
}

window.bilan = bilan
champ.value = location.hash.slice(1)
document.querySelector('form').addEventListener('submit', evenement => {
  evenement.preventDefault()
  lancer(champ.value.trim().toUpperCase())
})
if (new URLSearchParams(location.search).has('auto')) lancer(champ.value)
