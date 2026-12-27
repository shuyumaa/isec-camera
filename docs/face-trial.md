# Trying the player check on real people

The check's lines come from its models' makers and from a small trial. Before you rely on it, try it on people like your players. This measures how often it lets the right person in, the wrong person in, and a picture on a screen in.

## Who

- At least 30 people, all 18 or older, who agree in writing to what is below. None of them has to be a player.
- As many with dark skin as with light skin, and some with glasses, a beard, a headscarf or a cap.
- 30 people can only show that a mistake happens less than about 1 time in 10. For 1 in 100 you need 300 tries without one.

**What they agree to:** which pictures are taken, that face recognition compares them, who sees them, and the day they are deleted. They can say no, or change their mind, without giving a reason. Have the wording checked if your school or country has rules for this.

## Pictures

One folder per person, named with a number, not a name. Keep the list of who has which number somewhere else.

```
people.csv
p01/photo.jpg          the photo to compare with, from another day
p01/room-front.jpg     looking straight ahead
p01/room-left.jpg      head turned to their own left. For their right: room-right.jpg
p01/dark-front.jpg     the same in another light, under any name you like
p01/dark-left.jpg
p01/screen-front.jpg   the camera pointed at a phone or monitor that shows them
p01/screen-left.jpg
```

Take them with the webcams and phones players use, from where a player sits. `screen` is the one name with a meaning: those pictures should not pass.

`people.csv` puts each person in a group of your choice, such as skin tone on the [Monk scale](https://skintone.google/):

```
id,group
p01,1-3
p02,7-10
```

## Run

On your own computer, not the server. It needs Node 22.18 or newer. The pictures stay on the computer.

```sh
cd control
npm ci && npm run build && npm install --no-save sharp
node tools/face-trial.mjs /path/to/folder
```

It compares each person with their own photo in every light, and with five other people's photos. `--others 20` takes more. Every try is a line in `results.csv` in that folder.

## Read the result

- **Right person:** look at the groups and the lights. If one passes clearly less often than another, use **An admin decides** in **Settings** for those players' matches.
- **Wrong person** and **Phone or screen:** nobody should pass. The highest true rate shown is what your number of tries can rule out, 19 times out of 20.
- Don't move the line (`SAME` in `control/src/face-math.ts`) because of a few people. It has to sit well between the lowest score of a right person and the highest of a wrong one.

Then delete the folder, on the day you promised.
