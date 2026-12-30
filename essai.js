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
  return `${ici.candidateType}/${enFace.candidateType} ${ici.protocol}`
}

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
  fichier.onRequest(octets => empreinte(octets))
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
    bilan.trajet = await trajet(salon.getPeers()[peerId].connection)
    dire(`Trajet : ${bilan.trajet}`)
    try {
      await mesurerFichier(fichier, peerId)
      await mesurerBoutons(boutons, echo, peerId)
      bilan.fini = true
      dire('Terminé. Fais une photo de cet écran.')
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
