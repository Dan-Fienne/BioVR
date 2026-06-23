/**
 * Direct worker port of the user-provided legacy ProVR SurfaceVolumeBuilder.
 * The spatial-indexed distance field and marching-tetrahedra polygonizer are
 * preserved; worker cancellation, revision guards and resource ownership are
 * supplied by the new architecture.
 */
export const SURFACE_BUILD_WORKER_SOURCE = String.raw`
const ALGORITHM="legacy_provr_spatial_distance_field_marching_tetrahedra";
const CORNERS=[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]];
const TETS=[[0,5,1,6],[0,1,2,6],[0,2,3,6],[0,3,7,6],[0,7,4,6],[0,4,5,6]];
function clamp(v,a,b){return Math.max(a,Math.min(b,v));}
function finite(v){return Number.isFinite(v);}
function assertFiniteArray(values,label){for(let i=0;i<values.length;i+=1){if(!finite(values[i]))throw new RangeError(label+" contains a non-finite value at scalar index "+i);}}
function assertPositiveFinite(value,label){if(!finite(value)||value<=0)throw new RangeError(label+" must be a positive finite number");return value;}
function gridIndex(x,y,z,nx,ny){return x+nx*(y+ny*z);}
function key(x,y,z){return x+"|"+y+"|"+z;}
function computeBounds(coordinates,radii,padding){
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<radii.length;i+=1){
    const r=radii[i]+padding,x=coordinates[i*3],y=coordinates[i*3+1],z=coordinates[i*3+2];
    if(!finite(r)||!finite(x)||!finite(y)||!finite(z))throw new RangeError("Surface bounds received non-finite atom data at atom index "+i);
    min[0]=Math.min(min[0],x-r);min[1]=Math.min(min[1],y-r);min[2]=Math.min(min[2],z-r);
    max[0]=Math.max(max[0],x+r);max[1]=Math.max(max[1],y+r);max[2]=Math.max(max[2],z+r);
  }
  if(!min.every(finite)||!max.every(finite))throw new RangeError("Surface bounds are non-finite");
  return {min,max};
}
function chooseGrid(bounds,requestedSpacing,maxGridPoints){
  const ex=Math.max(.001,bounds.max[0]-bounds.min[0]),ey=Math.max(.001,bounds.max[1]-bounds.min[1]),ez=Math.max(.001,bounds.max[2]-bounds.min[2]);
  let spacing=Math.max(.35,Number(requestedSpacing)||.8),adjusted=false,nx=2,ny=2,nz=2;
  for(let iteration=0;iteration<24;iteration+=1){
    nx=Math.ceil(ex/spacing)+1;ny=Math.ceil(ey/spacing)+1;nz=Math.ceil(ez/spacing)+1;
    if(nx*ny*nz<=maxGridPoints)break;
    spacing*=1.18;adjusted=true;
  }
  return {spacing,nx,ny,nz,points:nx*ny*nz,adjusted};
}
function pointAt(bounds,spacing,x,y,z){return [bounds.min[0]+x*spacing,bounds.min[1]+y*spacing,bounds.min[2]+z*spacing];}
function buildSpatialIndex(coordinates,radii,spacing){
  let maxRadius=0;for(const radius of radii)maxRadius=Math.max(maxRadius,radius);
  const outsideBand=spacing*Math.sqrt(3)+.01,searchRadius=maxRadius+outsideBand,cellSize=Math.max(searchRadius,spacing,.001),cells=new Map();
  for(let atom=0;atom<radii.length;atom+=1){
    const x=Math.floor(coordinates[atom*3]/cellSize),y=Math.floor(coordinates[atom*3+1]/cellSize),z=Math.floor(coordinates[atom*3+2]/cellSize),k=key(x,y,z);
    let bucket=cells.get(k);if(!bucket){bucket=[];cells.set(k,bucket);}bucket.push(atom);
  }
  return {cells,cellSize,searchRadius,outsideValue:-outsideBand-1,maxRadius};
}
function evaluate(point,coordinates,radii,index){
  let best=-Infinity,owner=-1;
  const minX=Math.floor((point[0]-index.searchRadius)/index.cellSize),maxX=Math.floor((point[0]+index.searchRadius)/index.cellSize);
  const minY=Math.floor((point[1]-index.searchRadius)/index.cellSize),maxY=Math.floor((point[1]+index.searchRadius)/index.cellSize);
  const minZ=Math.floor((point[2]-index.searchRadius)/index.cellSize),maxZ=Math.floor((point[2]+index.searchRadius)/index.cellSize);
  for(let z=minZ;z<=maxZ;z+=1)for(let y=minY;y<=maxY;y+=1)for(let x=minX;x<=maxX;x+=1){
    const bucket=index.cells.get(key(x,y,z));if(!bucket)continue;
    for(const atom of bucket){
      const dx=point[0]-coordinates[atom*3],dy=point[1]-coordinates[atom*3+1],dz=point[2]-coordinates[atom*3+2];
      const value=radii[atom]-Math.sqrt(dx*dx+dy*dy+dz*dz);
      if(value>best){best=value;owner=atom;}
    }
  }
  return {value:owner>=0?best:index.outsideValue,owner};
}
function interpolate(a,b){
  if(!finite(a.value)||!finite(b.value)||!a.position.every(finite)||!b.position.every(finite))throw new RangeError("Surface interpolation received non-finite endpoints");
  const denominator=a.value-b.value;
  let t=Math.abs(denominator)<1e-8?.5:a.value/denominator;
  if(!finite(t))t=.5;
  t=clamp(t,0,1);
  const inv=1-t,position=[a.position[0]*inv+b.position[0]*t,a.position[1]*inv+b.position[1]*t,a.position[2]*inv+b.position[2]*t];
  if(!position.every(finite))throw new RangeError("Surface interpolation produced a non-finite vertex");
  return {position,owner:Math.abs(a.value)<=Math.abs(b.value)?a.owner:b.owner};
}
function edge(a,b){return a.inside===b.inside?null:interpolate(a,b);}
function pushVertex(out,point){out.positions.push(point.position[0],point.position[1],point.position[2]);out.owners.push(Math.max(0,point.owner));return out.positions.length/3-1;}
function pushTriangle(out,a,b,c,maxTriangles){if(out.indices.length/3>=maxTriangles)throw new Error("Surface triangle budget exceeded");out.indices.push(pushVertex(out,a),pushVertex(out,b),pushVertex(out,c));}
function polygonizeTet(out,corners,maxTriangles){
  const inside=corners.filter(c=>c.inside),outside=corners.filter(c=>!c.inside);if(inside.length===0||inside.length===4)return;
  if(inside.length===1){const a=edge(inside[0],outside[0]),b=edge(inside[0],outside[1]),c=edge(inside[0],outside[2]);if(a&&b&&c)pushTriangle(out,a,b,c,maxTriangles);return;}
  if(inside.length===3){const a=edge(outside[0],inside[0]),b=edge(outside[0],inside[2]),c=edge(outside[0],inside[1]);if(a&&b&&c)pushTriangle(out,a,b,c,maxTriangles);return;}
  const p0=edge(inside[0],outside[0]),p1=edge(inside[0],outside[1]),p2=edge(inside[1],outside[0]),p3=edge(inside[1],outside[1]);
  if(p0&&p1&&p2)pushTriangle(out,p0,p1,p2,maxTriangles);if(p2&&p1&&p3)pushTriangle(out,p2,p1,p3,maxTriangles);
}
self.onmessage=(event)=>{
  const {id,coordinates,radii,gridSpacing=.8,maxGridPoints=220000,maxTriangles=900000,probeRadius=1.4,bboxPadding=.15}=event.data;
  try{
    if(!(coordinates instanceof Float64Array)||!(radii instanceof Float32Array))throw new TypeError("Surface worker requires typed coordinate and radius arrays");
    if(radii.length===0||coordinates.length!==radii.length*3)throw new RangeError("Surface worker received inconsistent atom arrays");
    assertFiniteArray(coordinates,"Surface coordinates");assertFiniteArray(radii,"Surface radii");
    for(let i=0;i<radii.length;i+=1)assertPositiveFinite(radii[i],"Surface radius["+i+"]");
    assertPositiveFinite(Number(gridSpacing),"Surface grid spacing");assertPositiveFinite(Number(maxGridPoints),"Surface max grid points");assertPositiveFinite(Number(maxTriangles),"Surface max triangles");
    const bounds=computeBounds(coordinates,radii,Number(bboxPadding)||.15),grid=chooseGrid(bounds,Number(gridSpacing),Number(maxGridPoints)),values=new Float32Array(grid.points),owners=new Int32Array(grid.points);owners.fill(-1);
    const spatial=buildSpatialIndex(coordinates,radii,grid.spacing);
    for(let z=0;z<grid.nz;z+=1)for(let y=0;y<grid.ny;y+=1)for(let x=0;x<grid.nx;x+=1){const index=gridIndex(x,y,z,grid.nx,grid.ny),sample=evaluate(pointAt(bounds,grid.spacing,x,y,z),coordinates,radii,spatial);values[index]=sample.value;owners[index]=sample.owner;}
    const out={positions:[],indices:[],owners:[]};
    for(let z=0;z<grid.nz-1;z+=1)for(let y=0;y<grid.ny-1;y+=1)for(let x=0;x<grid.nx-1;x+=1){
      const cube=CORNERS.map(([ox,oy,oz])=>{const gx=x+ox,gy=y+oy,gz=z+oz,index=gridIndex(gx,gy,gz,grid.nx,grid.ny),value=values[index];return {position:pointAt(bounds,grid.spacing,gx,gy,gz),value,inside:value>=0,owner:owners[index]};});
      for(const tet of TETS)polygonizeTet(out,tet.map(i=>cube[i]),maxTriangles);
    }
    assertFiniteArray(out.positions,"Surface output positions");
    const positions=new Float32Array(out.positions),ownerAtomIndices=new Uint32Array(out.owners),IndexArray=positions.length/3>65535?Uint32Array:Uint16Array,indices=new IndexArray(out.indices);
    for(let i=0;i<indices.length;i+=1){if(indices[i]>=positions.length/3)throw new RangeError("Surface output contains an out-of-range index");}
    for(let i=0;i<ownerAtomIndices.length;i+=1){if(ownerAtomIndices[i]>=radii.length)throw new RangeError("Surface output contains an invalid owner index");}
    self.postMessage({id,positions,indices,ownerAtomIndices,algorithm:ALGORITHM,metadata:{atomCount:radii.length,probeRadius,gridSpacingRequested:gridSpacing,gridSpacingEffective:grid.spacing,gridAdjusted:grid.adjusted,gridPoints:grid.points,gridDimensions:[grid.nx,grid.ny,grid.nz],vertices:positions.length/3,triangles:indices.length/3,spatialCells:spatial.cells.size,spatialCellSize:spatial.cellSize,spatialSearchRadius:spatial.searchRadius,legacyFastPolygonizer:true,finiteValidation:true}},[positions.buffer,indices.buffer,ownerAtomIndices.buffer]);
  }catch(error){self.postMessage({id,error:error instanceof Error?error.message:String(error)});}
};`;
