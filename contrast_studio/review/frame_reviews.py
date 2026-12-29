"""Share drawing quality by media identity, independently of the timeline edit."""
import json


def picture_id(state, asset, recipe, index, base=False):
    key=str(index)
    image=None if base else recipe.get("art_frames",{}).get(key) or recipe["repairs"].get(key)
    if not image:
        return asset+"/"+key
    origin=recipe.get("picture_origins",{}).get(key)
    if origin and origin[0]==image and key in recipe.get("foreign_frames",{}):return origin[1]
    if image in recipe.get("image_sources",{}):return recipe["image_sources"][image]
    foreign=recipe.get("foreign_frames",{}).get(key)
    if foreign:
        source,number=foreign
        if len(source)==64:return source+"/"+str(number)
        versions=state.get("versions",{}).get(source,[])
        if len(versions)==1:return versions[0]+"/"+str(number)
    return image


def catalog(state):
    result={}
    def collect(asset,rows,recipe):
        for key,review in rows.items():
            identity=review.get("picture_id")
            if not identity:
                # Legacy reports saved the exact replacement PNG in appearance.
                image=json.loads(review["appearance"])[1]
                current=recipe.get("art_frames",{}).get(key) or recipe.get("repairs",{}).get(key)
                if image and current==image:
                    identity=picture_id(state,asset,recipe,int(key))
                else:identity=recipe.get("image_sources",{}).get(image,image) or asset+"/"+key
            if review.get("reviewed_at","")>=result.get(identity,{}).get("reviewed_at",""):
                result[identity]=review
    for take in state.get("takes",{}).values():
        collect(take["asset"],take.get("assessments",{}),take["recipe"])
    for rid,rows in state.get("assessments",{}).items():
        collect(rid.split("/",1)[1],rows,state.get("recipes",{}).get(rid,{}))
    return result
